import { WikiRawJiraConfig } from './config.js';
import {
  MediaRef,
  customFieldMarkdown,
  extractMentions,
  isPlaceholderOnly,
  parseJiraDate,
  plainText,
  richTextToMarkdown,
} from './jiraFormat.js';
import { localTime } from './slackCollector.js';
import { getToolText, parseToolPayload } from './slackParser.js';
import { FrontmatterValue, RawStore, RunChanges, emptyChanges, sha256 } from './store.js';

export type ToolCaller = (tool: string, args: Record<string, unknown>) => Promise<any>;

export interface JiraCollectorDeps {
  callTool: ToolCaller;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
}

type FetchedVia = 'jql' | 'link';

interface IssueState {
  key: string;
  project: string;
  file: string;
  updated: string;
  fetchedVia: FetchedVia;
  deleted?: boolean;
}

interface ProjectState {
  initialized: boolean;
  lastRunAt?: string;
}

interface JiraState {
  version: 1;
  projects: Record<string, ProjectState>;
  issues: Record<string, IssueState>;
  templates: Record<string, Record<string, string[]>>;
  siteProjects?: string[];
  siteProjectsAt?: string;
  fullCheckAt?: string;
  pendingLinks?: string[];
}

interface IssueIndexEntry {
  id: string;
  file: string;
  project: string;
  fetched_via: FetchedVia;
  parent?: string;
  links?: string[];
  children?: string[];
  deleted?: boolean;
}

interface IssueIndex {
  version: 1;
  issues: Record<string, IssueIndexEntry>;
}

export const JIRA_ISSUE_INDEX = '_index/jira-issues.json';

const SEARCH_PAGE = 100;
const COMMENT_PAGE = 100;
const CHANGELOG_PAGE = 50;
const KEY_BATCH = 50;
const MAX_RETRIES = 3;
const SITE_PROJECTS_REFRESH_MS = 24 * 60 * 60 * 1000;
const TEMPLATE_MIN_CHARS = 40;
const MAX_LINK_FETCHES_PER_RUN = 500;

const ISSUE_FIELDS = [
  'creator',
  'resolution',
  'resolutiondate',
  'components',
  'fixVersions',
  'subtasks',
  'attachment',
  'labels',
  'project',
];

export class JiraToolError extends Error {
  readonly statusCode?: number;

  constructor(message: string, statusCode?: number) {
    super(message);
    this.statusCode = statusCode;
  }
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const isRateLimited = (message: string): boolean =>
  /rate.?limit|429|too many requests/i.test(message);

const projectOf = (key: string): string => key.replace(/-\d+$/, '');

const nonEmpty = <T>(items: T[]): T[] | undefined => (items.length ? items : undefined);

const personName = (value: any): string | undefined =>
  typeof value?.displayName === 'string' && value.displayName.trim()
    ? value.displayName.trim()
    : undefined;

const named = (value: any): string | undefined =>
  typeof value?.name === 'string' && value.name.trim() ? value.name.trim() : undefined;

interface Attachment {
  id: string;
  filename: string;
  size?: number;
  mimeType?: string;
}

interface IssueData {
  id: string;
  key: string;
  fields: any;
  extra: any;
  comments: any[];
  remoteLinks: any[];
}

export class JiraCollector {
  private readonly config: WikiRawJiraConfig;
  private readonly store: RawStore;
  private readonly callTool: ToolCaller;
  private readonly now: () => Date;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly scope: ReadonlySet<string>;
  private readonly linkOnly: ReadonlySet<string>;
  private readonly skipCommentPatterns: RegExp[];
  private readonly skipCommentAuthors: ReadonlySet<string>;
  private readonly skipCustomFields: ReadonlySet<string>;
  private state!: JiraState;
  private index!: IssueIndex;
  private changes!: RunChanges;
  private runAt!: Date;
  private linkQueue!: Set<string>;
  private siteProjects!: Set<string>;

  constructor(config: WikiRawJiraConfig, store: RawStore, deps: JiraCollectorDeps) {
    this.config = config;
    this.store = store;
    this.callTool = deps.callTool;
    this.now = deps.now ?? (() => new Date());
    this.sleep = deps.sleep ?? defaultSleep;
    this.scope = new Set(config.projects);
    this.linkOnly = new Set(config.linkOnlyProjects);
    this.skipCommentPatterns = config.skipCommentPatterns.map(
      (pattern) => new RegExp(pattern, 'i'),
    );
    this.skipCommentAuthors = new Set(config.skipCommentAuthors);
    this.skipCustomFields = new Set(config.skipCustomFields.map((name) => name.toLowerCase()));
  }

  async run(): Promise<RunChanges> {
    this.runAt = this.now();
    this.changes = emptyChanges();
    this.state = this.store.readState<JiraState>('jira') ?? {
      version: 1,
      projects: {},
      issues: {},
      templates: {},
    };
    this.state.templates ??= {};
    this.linkQueue = new Set(this.state.pendingLinks ?? []);
    this.index = this.store.readData<IssueIndex>(JIRA_ISSUE_INDEX) ?? { version: 1, issues: {} };
    await this.refreshSiteProjects();

    for (const project of this.config.projects) {
      try {
        await this.syncProject(project);
      } catch (error) {
        this.warn(`project ${project} failed`, error);
      }
      this.persist();
    }

    await this.followLinks();
    this.persist();

    if (this.fullCheckDue()) {
      try {
        await this.fullCheck();
        this.state.fullCheckAt = this.runAt.toISOString();
      } catch (error) {
        this.warn('full check failed', error);
      }
      this.persist();
    }

    this.store.appendLog('jira', this.changes, this.runAt);
    return this.changes;
  }

  private warn(message: string, error?: unknown): void {
    const detail =
      error === undefined ? '' : `: ${error instanceof Error ? error.message : String(error)}`;
    this.changes.warnings.push(`${message}${detail}`);
  }

  private persist(): void {
    const children: Record<string, Set<string>> = {};
    for (const [key, entry] of Object.entries(this.index.issues)) {
      delete entry.children;
      if (entry.parent && !entry.deleted) (children[entry.parent] ??= new Set()).add(key);
    }
    for (const [parent, keys] of Object.entries(children)) {
      const entry = this.index.issues[parent];
      if (entry) entry.children = Array.from(keys).sort();
    }
    this.state.pendingLinks = this.linkQueue.size ? Array.from(this.linkQueue) : undefined;
    this.store.writeState('jira', this.state);
    this.store.writeData(JIRA_ISSUE_INDEX, this.index);
    this.store.saveManifest();
  }

  private async call(tool: string, args: Record<string, unknown>): Promise<any> {
    for (let attempt = 0; ; attempt++) {
      if (this.config.requestDelayMs > 0) await this.sleep(this.config.requestDelayMs);
      let message: string;
      let statusCode: number | undefined;
      try {
        const result = await this.callTool(tool, { cloudId: this.config.cloudId, ...args });
        const payload = parseToolPayload(result);
        if (!result?.isError && payload.error !== true) {
          return 'data' in payload ? payload.data : payload;
        }
        message =
          (typeof payload.message === 'string' && payload.message) ||
          getToolText(result) ||
          'tool returned an error';
        statusCode = typeof payload.statusCode === 'number' ? payload.statusCode : undefined;
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      if (!(statusCode === 429 || isRateLimited(message)) || attempt >= MAX_RETRIES) {
        throw new JiraToolError(`${tool}: ${message}`, statusCode);
      }
      await this.sleep(Math.max(this.config.requestDelayMs, 1000) * 2 ** (attempt + 2));
    }
  }

  private read(name: string, inputs: Record<string, unknown>, view?: string): Promise<any> {
    return this.call('executeRead', { name, inputs, ...(view ? { view } : {}) });
  }

  private async refreshSiteProjects(): Promise<void> {
    const at = this.state.siteProjectsAt;
    if (
      this.state.siteProjects &&
      at &&
      this.runAt.getTime() - new Date(at).getTime() < SITE_PROJECTS_REFRESH_MS
    ) {
      this.siteProjects = new Set(this.state.siteProjects);
      return;
    }
    const keys = new Set<string>([...this.config.projects, ...this.config.linkOnlyProjects]);
    try {
      for (let startAt = 0; ; startAt += SEARCH_PAGE) {
        const page = await this.read('listJiraProjects', { startAt, maxResults: SEARCH_PAGE });
        const values: any[] = Array.isArray(page?.values) ? page.values : [];
        for (const project of values) if (typeof project?.key === 'string') keys.add(project.key);
        if (values.length < SEARCH_PAGE || page?.isLast === true) break;
      }
      this.state.siteProjects = Array.from(keys).sort();
      this.state.siteProjectsAt = this.runAt.toISOString();
    } catch (error) {
      this.warn('project list failed', error);
      for (const key of this.state.siteProjects ?? []) keys.add(key);
    }
    this.siteProjects = keys;
  }

  private async *searchIssues(
    jql: string,
  ): AsyncGenerator<{ id: string; key: string; updated: string }> {
    let nextPageToken: string | undefined;
    do {
      const args: Record<string, unknown> = { jql, maxResults: SEARCH_PAGE, fields: ['updated'] };
      if (nextPageToken) args.nextPageToken = nextPageToken;
      const page = await this.call('searchJiraIssuesUsingJql', args);
      const issues: any[] = Array.isArray(page?.issues) ? page.issues : [];
      for (const issue of issues) {
        if (typeof issue?.key !== 'string') continue;
        yield {
          id: String(issue.id ?? issue.key),
          key: issue.key,
          updated: String(issue.fields?.updated ?? ''),
        };
      }
      nextPageToken =
        page?.isLast === false && typeof page?.nextPageToken === 'string'
          ? page.nextPageToken
          : undefined;
    } while (nextPageToken);
  }

  private createdClause(): string {
    return `created >= "${this.config.since}"`;
  }

  private async syncProject(project: string): Promise<void> {
    const projectState: ProjectState = (this.state.projects[project] ??= { initialized: false });
    const window = projectState.initialized
      ? ` AND updated >= -${Math.ceil(this.config.lookbackDays)}d`
      : '';
    const jql = `project = "${project}" AND ${this.createdClause()}${window} ORDER BY updated ASC`;
    let processed = 0;
    for await (const hit of this.searchIssues(jql)) {
      const known = this.state.issues[hit.id];
      if (
        known &&
        !known.deleted &&
        known.updated === hit.updated &&
        known.fetchedVia === 'jql' &&
        this.store.exists(known.file)
      ) {
        continue;
      }
      try {
        await this.syncIssue(hit.key, 'jql');
      } catch (error) {
        this.warn(`issue ${hit.key} failed`, error);
      }
      if (++processed % 20 === 0) this.persist();
    }
    projectState.initialized = true;
    projectState.lastRunAt = this.runAt.toISOString();
  }

  private async fetchIssue(key: string): Promise<IssueData> {
    const evidence = await this.call('getJiraIssue', {
      issueIdOrKey: key,
      view: 'evidence',
      responseContentFormat: 'html',
    });
    const extra = await this.call('getJiraIssue', {
      issueIdOrKey: key,
      view: 'full',
      fields: ISSUE_FIELDS,
      fieldsByKeys: true,
    });
    const issueKey: string = evidence?.key ?? key;
    const comments: any[] = [];
    for (let startAt = 0; ; startAt += COMMENT_PAGE) {
      const page = await this.read('listJiraIssueComments', {
        issueIdOrKey: issueKey,
        orderBy: 'created',
        startAt,
        maxResults: COMMENT_PAGE,
      });
      const items: any[] = Array.isArray(page?.comments) ? page.comments : [];
      comments.push(...items);
      if (items.length === 0 || page?.isLast !== false) break;
    }
    let remoteLinks: any[] = [];
    try {
      const links = await this.read('listJiraIssueRemoteIssueLinks', { issueIdOrKey: issueKey });
      remoteLinks = Array.isArray(links) ? links : [];
    } catch (error) {
      this.warn(`issue ${issueKey} remote links failed`, error);
    }
    return {
      id: String(evidence?.id ?? extra?.id ?? key),
      key: issueKey,
      fields: evidence?.fields ?? {},
      extra: extra?.fields ?? {},
      comments,
      remoteLinks,
    };
  }

  private async syncIssue(key: string, via: FetchedVia): Promise<void> {
    let data: IssueData;
    try {
      data = await this.fetchIssue(key);
    } catch (error) {
      if (error instanceof JiraToolError && error.statusCode === 404) {
        this.markIssueDeleted(key);
        return;
      }
      throw error;
    }
    const previous = this.state.issues[data.id];
    const fetchedVia: FetchedVia = via === 'jql' || previous?.fetchedVia === 'jql' ? 'jql' : 'link';
    if (previous && previous.key !== data.key && !previous.deleted) {
      this.markFileDeleted(previous.file, previous.key);
    }
    const project = data.extra?.project?.key ?? projectOf(data.key);
    const relPath = `jira/${project}/${data.key}.md`;
    const attachments = this.listAttachments(data);
    const { frontmatter, body, parent, links } = this.render(data, attachments, fetchedVia);
    const outcome = this.store.writeDocument(
      { relPath, source: 'jira', frontmatter, body },
      this.runAt,
    );
    if (outcome === 'added') this.changes.added.push(relPath);
    if (outcome === 'updated') this.changes.updated.push(relPath);
    this.state.issues[data.id] = {
      key: data.key,
      project,
      file: relPath,
      updated: String(data.fields?.updated ?? ''),
      fetchedVia,
    };
    if (previous && previous.key !== data.key) delete this.index.issues[previous.key];
    this.index.issues[data.key] = {
      id: data.id,
      file: relPath,
      project,
      fetched_via: fetchedVia,
      ...(parent ? { parent } : {}),
      ...(links.length ? { links } : {}),
    };
    if (fetchedVia === 'jql') {
      const related = [
        ...(parent ? [parent] : []),
        ...links.map((link) => link.split(' ').pop()!),
        ...((data.extra?.subtasks as any[]) ?? []).map((task) => task?.key).filter(Boolean),
      ];
      for (const relatedKey of related) this.queueLink(relatedKey);
    }
  }

  private queueLink(key: string): void {
    const project = projectOf(key);
    if (this.linkOnly.has(project)) return;
    if (this.index.issues[key] && !this.index.issues[key].deleted) return;
    this.linkQueue.add(key);
  }

  private async recentKeys(keys: string[]): Promise<Set<string>> {
    const recent = new Set<string>();
    for (let i = 0; i < keys.length; i += KEY_BATCH) {
      const batch = keys.slice(i, i + KEY_BATCH);
      const jql = `key in (${batch.map((key) => `"${key}"`).join(', ')}) AND ${this.createdClause()}`;
      try {
        for await (const hit of this.searchIssues(jql)) recent.add(hit.key);
      } catch (error) {
        this.warn('linked issue lookup failed', error);
        for (const key of batch) recent.add(key);
      }
    }
    return recent;
  }

  private async followLinks(): Promise<void> {
    const pending = Array.from(this.linkQueue).filter((key) => {
      const known = this.index.issues[key];
      if (known && !known.deleted) this.linkQueue.delete(key);
      return !known || known.deleted;
    });
    const batch = pending.slice(0, MAX_LINK_FETCHES_PER_RUN);
    const recent = await this.recentKeys(batch);
    let fetched = 0;
    for (const key of batch) {
      this.linkQueue.delete(key);
      if (!recent.has(key)) continue;
      fetched++;
      try {
        await this.syncIssue(key, 'link');
      } catch (error) {
        if (
          error instanceof JiraToolError &&
          (error.statusCode === 403 || error.statusCode === 404)
        ) {
          this.warn(`linked issue ${key} is not accessible`);
        } else {
          this.linkQueue.add(key);
          this.warn(`linked issue ${key} failed`, error);
        }
      }
      if (fetched % 20 === 0) this.persist();
    }
    if (this.linkQueue.size) {
      this.warn(`link fetch limit reached, ${this.linkQueue.size} issues left for the next run`);
    }
  }

  private fullCheckDue(): boolean {
    const at = this.state.fullCheckAt;
    return (
      !at || this.runAt.getTime() - new Date(at).getTime() >= this.config.fullCheckHours * 3600_000
    );
  }

  private async fullCheck(): Promise<void> {
    const seen = new Map<string, string>();
    for (const project of this.config.projects) {
      const jql = `project = "${project}" AND ${this.createdClause()}`;
      for await (const hit of this.searchIssues(jql)) seen.set(hit.id, hit.updated);
    }
    const linkIds = Object.entries(this.state.issues)
      .filter(([, issue]) => !issue.deleted && issue.fetchedVia === 'link')
      .map(([id]) => id);
    for (let i = 0; i < linkIds.length; i += KEY_BATCH) {
      const ids = linkIds.slice(i, i + KEY_BATCH);
      const jql = `id in (${ids.join(', ')})`;
      try {
        for await (const hit of this.searchIssues(jql)) seen.set(hit.id, hit.updated);
      } catch (error) {
        this.warn('linked issue check failed', error);
        for (const id of ids) seen.set(id, this.state.issues[id].updated);
      }
    }
    for (const [id, issue] of Object.entries(this.state.issues)) {
      if (issue.deleted) continue;
      const updated = seen.get(id);
      if (updated === undefined) {
        const inScope = this.scope.has(issue.project);
        if (inScope && issue.fetchedVia === 'jql') {
          try {
            await this.syncIssue(issue.key, 'jql');
          } catch (error) {
            this.warn(`issue ${issue.key} check failed`, error);
          }
        } else {
          this.markIssueDeleted(issue.key);
        }
      } else if (updated !== issue.updated) {
        try {
          await this.syncIssue(issue.key, issue.fetchedVia);
        } catch (error) {
          this.warn(`issue ${issue.key} refresh failed`, error);
        }
      }
    }
  }

  private markIssueDeleted(key: string): void {
    const entry = Object.entries(this.state.issues).find(([, issue]) => issue.key === key);
    if (!entry) return;
    const [, issue] = entry;
    if (issue.deleted) return;
    this.markFileDeleted(issue.file, key);
    issue.deleted = true;
  }

  private markFileDeleted(file: string, key: string): void {
    if (this.store.markDeleted(file, this.runAt)) this.changes.deleted.push(file);
    const indexed = this.index.issues[key];
    if (indexed) indexed.deleted = true;
  }

  private listAttachments(data: IssueData): Attachment[] {
    const list: any[] = Array.isArray(data.extra?.attachment) ? data.extra.attachment : [];
    return list
      .filter((raw) => raw?.id !== undefined && typeof raw?.filename === 'string')
      .map((raw) => ({
        id: String(raw.id),
        filename: raw.filename,
        size: typeof raw.size === 'number' ? raw.size : undefined,
        mimeType: typeof raw.mimeType === 'string' ? raw.mimeType : undefined,
      }));
  }

  private time(value: string | undefined): { stamp: string; frontmatter: string } | undefined {
    const date = parseJiraDate(value);
    if (!date) return undefined;
    const local = localTime(date, this.config.timezone);
    return {
      stamp: `${local.date} ${local.time}`,
      frontmatter: `${local.date} ${local.time} ${local.offset}`,
    };
  }

  private isTemplate(field: string, markdown: string, issueId: string): boolean {
    if (isPlaceholderOnly(markdown)) return true;
    const text = plainText(markdown);
    if (text.length < TEMPLATE_MIN_CHARS) return false;
    const hash = sha256(text).slice(0, 16);
    const byField = (this.state.templates[field] ??= {});
    const issues = (byField[hash] ??= []);
    if (!issues.includes(issueId) && issues.length < this.config.templateMinIssues) {
      issues.push(issueId);
    }
    return issues.length >= this.config.templateMinIssues;
  }

  private skipComment(comment: any, markdown: string): boolean {
    const author = personName(comment?.author);
    if (author && this.skipCommentAuthors.has(author)) return true;
    if (!markdown.trim()) return true;
    const text = plainText(markdown);
    return this.skipCommentPatterns.some((pattern) => pattern.test(text));
  }

  private render(
    data: IssueData,
    attachments: Attachment[],
    fetchedVia: FetchedVia,
  ): {
    frontmatter: Record<string, FrontmatterValue>;
    body: string;
    parent?: string;
    links: string[];
  } {
    const fields = data.fields ?? {};
    const extra = data.extra ?? {};
    const resolveMedia = (media: MediaRef): string => `[ek: ${media.alt ?? 'görsel'}]`;

    const sections: string[] = [`# ${data.key} ${String(fields.summary ?? '').trim()}`.trim()];
    const mentionText: string[] = [];

    const description =
      typeof fields.description === 'string'
        ? richTextToMarkdown(fields.description, resolveMedia)
        : '';
    if (description) {
      sections.push(`## Description\n\n${description}`);
      mentionText.push(description);
    }

    const customParts: string[] = [];
    const customFields: Record<string, any> =
      fields.customFields && typeof fields.customFields === 'object' ? fields.customFields : {};
    for (const [name, field] of Object.entries(customFields)) {
      if (this.skipCustomFields.has(name.toLowerCase())) continue;
      if (this.skipCustomFields.has(String(field?.id ?? '').toLowerCase())) continue;
      const markdown = customFieldMarkdown(field?.value, resolveMedia);
      if (!markdown) continue;
      if (this.isTemplate(name, markdown, data.id)) continue;
      customParts.push(
        markdown.includes('\n') ? `### ${name}\n\n${markdown}` : `- **${name}:** ${markdown}`,
      );
      mentionText.push(markdown);
    }
    if (customParts.length) sections.push(`## Custom fields\n\n${customParts.join('\n\n')}`);

    const commentParts: string[] = [];
    for (const comment of data.comments) {
      const body =
        typeof comment?.body === 'string' ? richTextToMarkdown(comment.body, resolveMedia) : '';
      if (this.skipComment(comment, body)) continue;
      const meta = [
        personName(comment?.author) ?? 'Bilinmeyen',
        this.time(comment?.created)?.stamp,
        `comment-${comment?.id}`,
        comment?.parentId ? `yanıt: comment-${comment.parentId}` : undefined,
        this.time(comment?.updated)?.stamp &&
        comment?.updated &&
        comment.updated !== comment.created
          ? `düzenlendi: ${this.time(comment.updated)!.stamp}`
          : undefined,
        comment?.visibility?.value ? `görünürlük: ${comment.visibility.value}` : undefined,
      ].filter(Boolean);
      commentParts.push(`### ${meta.join(' · ')}\n\n${body}`);
      mentionText.push(body);
    }
    if (commentParts.length) sections.push(`## Comments\n\n${commentParts.join('\n\n')}`);

    if (attachments.length) {
      const lines = attachments.map((attachment) => {
        const size =
          attachment.size !== undefined
            ? `, ${Math.max(1, Math.round(attachment.size / 1024))} KB`
            : '';
        return `- ${attachment.filename} (${attachment.mimeType ?? 'bilinmeyen tür'}${size})`;
      });
      sections.push(`## Ekler\n\n${lines.join('\n')}`);
    }

    const links: string[] = [];
    for (const link of Array.isArray(fields.issuelinks) ? fields.issuelinks : []) {
      if (link?.outwardIssue?.key) {
        links.push(`${link.type?.outward ?? 'relates to'} ${link.outwardIssue.key}`);
      } else if (link?.inwardIssue?.key) {
        links.push(`${link.type?.inward ?? 'relates to'} ${link.inwardIssue.key}`);
      }
    }

    const remoteLinks: string[] = [];
    for (const remote of data.remoteLinks) {
      const url = remote?.object?.url ?? remote?.url;
      if (typeof url !== 'string') continue;
      const title = remote?.object?.title ?? remote?.title;
      remoteLinks.push(title && title !== url ? `${title} <${url}>` : url);
      mentionText.push(url);
    }

    const mentions = extractMentions(mentionText.join('\n'), {
      projects: this.siteProjects,
      selfKey: data.key,
      gitlabUrl: this.config.gitlabUrl,
    });
    const parent: string | undefined = fields.parent?.key ?? extra.parent?.key;
    const subtasks: string[] = (Array.isArray(extra.subtasks) ? extra.subtasks : [])
      .map((task: any) => task?.key)
      .filter((key: unknown): key is string => typeof key === 'string');
    const labels: string[] = (
      Array.isArray(fields.labels) ? fields.labels : (extra.labels ?? [])
    ).filter((label: unknown): label is string => typeof label === 'string');
    const created = this.time(fields.created);
    const updated = this.time(fields.updated);
    const resolved = this.time(extra.resolutiondate ?? fields.resolutiondate);

    const frontmatter: Record<string, FrontmatterValue> = {
      kind: 'issue',
      id: data.id,
      key: data.key,
      url: `${this.config.siteUrl}/browse/${data.key}`,
      project: extra.project?.key ?? projectOf(data.key),
      title: String(fields.summary ?? '').trim() || undefined,
      type: named(fields.issuetype),
      status: named(fields.status),
      resolution: named(extra.resolution ?? fields.resolution),
      priority: named(fields.priority),
      creator: personName(extra.creator),
      reporter: personName(fields.reporter),
      assignee: personName(fields.assignee),
      labels: nonEmpty(labels),
      components: nonEmpty(
        (Array.isArray(extra.components) ? extra.components : [])
          .map(named)
          .filter((name: unknown): name is string => !!name),
      ),
      fix_versions: nonEmpty(
        (Array.isArray(extra.fixVersions) ? extra.fixVersions : [])
          .map(named)
          .filter((name: unknown): name is string => !!name),
      ),
      parent,
      subtasks: nonEmpty(subtasks),
      links: nonEmpty(links),
      remote_links: nonEmpty(remoteLinks),
      attachments: nonEmpty(attachments.map((attachment) => attachment.filename)),
      mentions_jira: nonEmpty(
        mentions.jira.filter(
          (key) => key !== parent && !links.some((link) => link.endsWith(` ${key}`)),
        ),
      ),
      mentions_slack: nonEmpty(mentions.slack),
      mentions_gitlab: nonEmpty(mentions.gitlab),
      created: created?.frontmatter,
      updated: updated?.frontmatter,
      resolved: resolved?.frontmatter,
      fetched_via: fetchedVia,
    };

    return { frontmatter, body: `${sections.join('\n\n')}\n`, parent, links };
  }
}
