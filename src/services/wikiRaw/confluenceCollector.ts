import { WikiRawConfluenceConfig } from './config.js';
import {
  confluenceHtmlToMarkdown,
  hasContent,
  redactSecrets,
  removeLines,
  templateCandidateLines,
} from './confluenceFormat.js';
import { extractMentions } from './jiraFormat.js';
import { localTime } from './slackCollector.js';
import { getToolText, parseToolPayload } from './slackParser.js';
import { FrontmatterValue, RawStore, RunChanges, emptyChanges, sha256 } from './store.js';

export type ToolCaller = (tool: string, args: Record<string, unknown>) => Promise<any>;

export interface ConfluenceCollectorDeps {
  callTool: ToolCaller;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
}

interface SpaceState {
  id?: string;
  name?: string;
  type?: string;
  homepageId?: string;
  initialized: boolean;
  lastRunAt?: string;
}

interface PageState {
  space: string;
  file?: string;
  lastModified?: string;
  version?: number;
  commentsAt?: string;
  skipped?: boolean;
  outOfScope?: boolean;
  deleted?: boolean;
}

interface ConfluenceState {
  version: 1;
  spaces: Record<string, SpaceState>;
  spacesAt?: string;
  pages: Record<string, PageState>;
  templates: Record<string, Record<string, string[]>>;
  fullCheckAt?: string;
  scopeKey?: string;
  jiraProjects?: string[];
  jiraProjectsAt?: string;
}

interface PageIndexEntry {
  type: string;
  title: string;
  space?: string;
  file?: string;
  parent?: string;
  ancestors?: string[];
  children?: string[];
  skipped?: boolean;
  deleted?: boolean;
}

interface PageIndex {
  version: 1;
  pages: Record<string, PageIndexEntry>;
}

interface SpaceIndex {
  version: 1;
  refreshed_at?: string;
  spaces: Record<
    string,
    { id?: string; name?: string; type?: string; homepage_id?: string; folder: string }
  >;
}

interface UserIndex {
  version: 1;
  users: Record<string, string>;
}

interface FetchedPage {
  id: string;
  data: any;
  space: string;
  ancestors: any[];
  labels: string[];
  comments: any[];
  markdown: string;
  warnings: string[];
  pageLinks: Set<string>;
}

export const CONFLUENCE_PAGE_INDEX = '_index/confluence-pages.json';
export const CONFLUENCE_SPACE_INDEX = '_index/confluence-spaces.json';
export const ATLASSIAN_USER_INDEX = '_index/atlassian-users.json';

const SEARCH_PAGE = 100;
const LIST_PAGE = 250;
const BATCH = 50;
const MAX_RETRIES = 3;
const SPACES_REFRESH_MS = 24 * 60 * 60 * 1000;
const TEMPLATE_MIN_CHARS = 12;
const CONTENT_TYPES = ['page', 'blogpost'];

export class ConfluenceToolError extends Error {
  readonly statusCode?: number;

  constructor(message: string, statusCode?: number) {
    super(message);
    this.statusCode = statusCode;
  }
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const isRateLimited = (message: string): boolean =>
  /rate.?limit|429|too many requests/i.test(message);

const isNotFound = (error: unknown): boolean =>
  error instanceof ConfluenceToolError &&
  (error.statusCode === 404 || /not.?found|404/i.test(error.message));

const nonEmpty = <T>(items: T[]): T[] | undefined => (items.length ? items : undefined);

const cursorOf = (page: any): string | undefined => {
  if (typeof page?.nextCursor === 'string' && page.nextCursor) return page.nextCursor;
  const next = page?._links?.next;
  if (typeof next !== 'string') return undefined;
  try {
    return new URL(next, 'https://x.invalid').searchParams.get('cursor') ?? undefined;
  } catch {
    return undefined;
  }
};

const versionOf = (snapshotToken: unknown): number | undefined => {
  const match = typeof snapshotToken === 'string' ? snapshotToken.match(/^v:(\d+)$/) : null;
  return match ? Number(match[1]) : undefined;
};

const folderName = (key: string, name?: string): string => {
  if (!key.startsWith('~')) return key;
  const slug = (name ?? key.slice(1))
    .trim()
    .replace(/[\s/\\:*?"<>|]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `personal-${slug || key.slice(1)}`;
};

const indent = (text: string, prefix: string): string =>
  text
    .split('\n')
    .map((line) => (line ? `${prefix}${line}` : ''))
    .join('\n');

export class ConfluenceCollector {
  private readonly config: WikiRawConfluenceConfig;
  private readonly store: RawStore;
  private readonly callTool: ToolCaller;
  private readonly now: () => Date;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly infoEmojis: ReadonlySet<string>;
  private readonly skipLabels: ReadonlySet<string>;
  private readonly skipCommentAuthors: ReadonlySet<string>;
  private readonly excludePages: ReadonlySet<string>;
  private readonly titlePatterns: RegExp[];
  private state!: ConfluenceState;
  private index!: PageIndex;
  private users!: UserIndex;
  private changes!: RunChanges;
  private runAt!: Date;
  private jiraProjects!: Set<string>;

  constructor(config: WikiRawConfluenceConfig, store: RawStore, deps: ConfluenceCollectorDeps) {
    this.config = config;
    this.store = store;
    this.callTool = deps.callTool;
    this.now = deps.now ?? (() => new Date());
    this.sleep = deps.sleep ?? defaultSleep;
    this.infoEmojis = new Set(config.infoEmojis);
    this.skipLabels = new Set(config.skipLabels.map((label) => label.toLowerCase()));
    this.skipCommentAuthors = new Set(config.skipCommentAuthors);
    this.excludePages = new Set(config.excludePages);
    this.titlePatterns = config.excludeTitlePatterns.map((pattern) => new RegExp(pattern, 'iu'));
  }

  private scopeReason(
    space: string,
    id: string,
    ancestorIds: string[],
    title: string,
  ): string | undefined {
    if (this.excludePages.has(id)) return 'is excluded';
    if (this.titlePatterns.some((pattern) => pattern.test(title))) return 'has an excluded title';
    const scope = this.config.scopes[space];
    if (!scope) return undefined;
    const chain = [id, ...ancestorIds];
    if (scope.exclude.some((item) => chain.includes(item))) return 'is under an excluded folder';
    if (scope.include.length && !scope.include.some((item) => chain.includes(item))) {
      return 'is outside the included folders';
    }
    return undefined;
  }

  private scopeCql(space: string): string {
    const parts: string[] = [];
    const scope = this.config.scopes[space];
    if (scope?.include.length) {
      const ids = scope.include.join(', ');
      parts.push(`(id in (${ids}) OR ancestor in (${ids}))`);
    }
    const excluded = [...(scope?.exclude ?? []), ...this.config.excludePages];
    if (excluded.length) {
      const ids = Array.from(new Set(excluded)).join(', ');
      parts.push(`id not in (${ids})`);
      if (scope?.exclude.length) parts.push(`ancestor not in (${scope.exclude.join(', ')})`);
    }
    return parts.map((part) => ` AND ${part}`).join('');
  }

  private applyScope(): void {
    const scopeKey = sha256(
      JSON.stringify([
        this.config.spaces,
        this.config.scopes,
        this.config.excludePages,
        this.config.excludeTitlePatterns,
      ]),
    ).slice(0, 16);
    if (this.state.scopeKey && this.state.scopeKey !== scopeKey) {
      for (const space of Object.values(this.state.spaces)) space.initialized = false;
    }
    this.state.scopeKey = scopeKey;
    for (const [id, page] of Object.entries(this.state.pages)) {
      if (page.deleted || page.outOfScope) continue;
      const indexed = this.index.pages[id];
      const reason = this.scopeReason(page.space, id, indexed?.ancestors ?? [], indexed?.title ?? '');
      if (!reason) continue;
      if (page.file && this.store.markDeleted(page.file, this.runAt)) {
        this.changes.deleted.push(page.file);
      }
      this.state.pages[id] = { space: page.space, outOfScope: true };
      if (indexed) indexed.skipped = true;
    }
  }

  async run(): Promise<RunChanges> {
    this.runAt = this.now();
    this.changes = emptyChanges();
    this.state = this.store.readState<ConfluenceState>('confluence') ?? {
      version: 1,
      spaces: {},
      pages: {},
      templates: {},
    };
    this.index = this.store.readData<PageIndex>(CONFLUENCE_PAGE_INDEX) ?? { version: 1, pages: {} };
    this.users = this.store.readData<UserIndex>(ATLASSIAN_USER_INDEX) ?? { version: 1, users: {} };
    await this.refreshJiraProjects();
    await this.refreshSpaces();
    this.applyScope();
    for (const space of this.config.spaces) {
      try {
        await this.syncSpace(space);
      } catch (error) {
        this.warn(`space ${space} failed`, error);
      }
      this.persist();
    }

    if (this.fullCheckDue()) {
      try {
        await this.fullCheck();
        this.state.fullCheckAt = this.runAt.toISOString();
      } catch (error) {
        this.warn('full check failed', error);
      }
      this.persist();
    }

    this.store.appendLog('confluence', this.changes, this.runAt);
    return this.changes;
  }

  private warn(message: string, error?: unknown): void {
    const detail =
      error === undefined ? '' : `: ${error instanceof Error ? error.message : String(error)}`;
    this.changes.warnings.push(`${message}${detail}`);
  }

  private persist(): void {
    const children: Record<string, Set<string>> = {};
    for (const [id, entry] of Object.entries(this.index.pages)) {
      delete entry.children;
      if (entry.parent && !entry.deleted) (children[entry.parent] ??= new Set()).add(id);
    }
    for (const [parent, ids] of Object.entries(children)) {
      const entry = this.index.pages[parent];
      if (entry) entry.children = Array.from(ids).sort();
    }
    this.store.writeState('confluence', this.state);
    this.store.writeData(CONFLUENCE_PAGE_INDEX, this.index);
    this.store.writeData(ATLASSIAN_USER_INDEX, this.users);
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
        throw new ConfluenceToolError(`${tool}: ${message}`, statusCode);
      }
      await this.sleep(Math.max(this.config.requestDelayMs, 1000) * 2 ** (attempt + 2));
    }
  }

  private read(name: string, inputs: Record<string, unknown>): Promise<any> {
    return this.call('executeRead', { name, inputs });
  }

  private async refreshJiraProjects(): Promise<void> {
    const fromJira = this.store.readState<{ siteProjects?: string[] }>('jira')?.siteProjects;
    if (fromJira?.length) {
      this.jiraProjects = new Set(fromJira);
      return;
    }
    const at = this.state.jiraProjectsAt;
    if (
      this.state.jiraProjects &&
      at &&
      this.runAt.getTime() - new Date(at).getTime() < SPACES_REFRESH_MS
    ) {
      this.jiraProjects = new Set(this.state.jiraProjects);
      return;
    }
    const keys = new Set<string>();
    try {
      for (let startAt = 0; ; startAt += SEARCH_PAGE) {
        const page = await this.read('listJiraProjects', { startAt, maxResults: SEARCH_PAGE });
        const values: any[] = Array.isArray(page?.values) ? page.values : [];
        for (const project of values) if (typeof project?.key === 'string') keys.add(project.key);
        if (values.length < SEARCH_PAGE || page?.isLast === true) break;
      }
      this.state.jiraProjects = Array.from(keys).sort();
      this.state.jiraProjectsAt = this.runAt.toISOString();
    } catch (error) {
      this.warn('jira project list failed', error);
      for (const key of this.state.jiraProjects ?? []) keys.add(key);
    }
    this.jiraProjects = keys;
  }

  private async refreshSpaces(): Promise<void> {
    const at = this.state.spacesAt;
    const missing = this.config.spaces.some((key) => !this.state.spaces[key]?.id);
    if (!missing && at && this.runAt.getTime() - new Date(at).getTime() < SPACES_REFRESH_MS) {
      return;
    }
    try {
      const page = await this.read('listConfluenceSpaces', {
        keys: this.config.spaces.join(','),
        limit: LIST_PAGE,
      });
      const results: any[] = Array.isArray(page?.results) ? page.results : [];
      for (const space of results) {
        if (typeof space?.key !== 'string') continue;
        const state = (this.state.spaces[space.key] ??= { initialized: false });
        state.id = space.id !== undefined ? String(space.id) : state.id;
        state.name = typeof space.name === 'string' ? space.name : state.name;
        state.type = typeof space.type === 'string' ? space.type : state.type;
        if (space.homepageId !== undefined && space.homepageId !== null) {
          state.homepageId = String(space.homepageId);
        }
      }
      for (const key of this.config.spaces) {
        if (!results.some((space) => space?.key === key)) {
          this.warn(`space ${key} not found or not accessible`);
        }
      }
      this.state.spacesAt = this.runAt.toISOString();
    } catch (error) {
      this.warn('space list failed', error);
    }
    const spaceIndex: SpaceIndex = {
      version: 1,
      refreshed_at: this.state.spacesAt,
      spaces: {},
    };
    for (const key of this.config.spaces) {
      const state = this.state.spaces[key];
      spaceIndex.spaces[key] = {
        id: state?.id,
        name: state?.name,
        type: state?.type,
        homepage_id: state?.homepageId,
        folder: `confluence/${folderName(key, state?.name)}`,
      };
    }
    this.store.writeData(CONFLUENCE_SPACE_INDEX, spaceIndex);
  }

  private spaceKeyById(spaceId: unknown): string | undefined {
    if (spaceId === undefined || spaceId === null) return undefined;
    const id = String(spaceId);
    return Object.entries(this.state.spaces).find(([, space]) => space.id === id)?.[0];
  }

  private localDay(date: Date): string {
    return localTime(date, this.config.timezone).date;
  }

  private windowStart(space: SpaceState): string {
    if (!space.initialized || !space.lastRunAt) return this.config.since;
    const from = new Date(
      new Date(space.lastRunAt).getTime() - this.config.lookbackDays * 24 * 3600_000,
    );
    const day = this.localDay(from);
    return day > this.config.since ? day : this.config.since;
  }

  private async *search(
    cql: string,
  ): AsyncGenerator<{
    id: string;
    type: string;
    title: string;
    lastModified: string;
    webui: string;
  }> {
    let cursor: string | undefined;
    do {
      const args: Record<string, unknown> = { cql, limit: SEARCH_PAGE };
      if (cursor) args.cursor = cursor;
      const page = await this.call('searchConfluence', args);
      const results: any[] = Array.isArray(page?.results) ? page.results : [];
      for (const hit of results) {
        const content = hit?.content ?? {};
        if (content.id === undefined) continue;
        yield {
          id: String(content.id),
          type: String(content.type ?? ''),
          title: String(content.title ?? hit.title ?? ''),
          lastModified: String(hit.lastModified ?? ''),
          webui: String(content._links?.webui ?? hit.url ?? ''),
        };
      }
      cursor = results.length ? cursorOf(page) : undefined;
    } while (cursor);
  }

  private async syncSpace(key: string): Promise<void> {
    const space: SpaceState = (this.state.spaces[key] ??= { initialized: false });
    const from = this.windowStart(space);
    const wanted = new Set<string>();

    const pagesCql = `space = "${key}" AND type in (${CONTENT_TYPES.join(', ')}) AND lastmodified >= "${from}"${this.scopeCql(key)} ORDER BY lastmodified ASC`;
    for await (const hit of this.search(pagesCql)) {
      if (this.excludePages.has(hit.id)) continue;
      if (this.titlePatterns.some((pattern) => pattern.test(hit.title))) continue;
      const known = this.state.pages[hit.id];
      if (
        known &&
        !known.deleted &&
        known.lastModified === hit.lastModified &&
        (known.skipped || (known.file && this.store.exists(known.file)))
      ) {
        continue;
      }
      wanted.add(hit.id);
    }

    const commentsCql = `space = "${key}" AND type = comment AND lastmodified >= "${from}" ORDER BY lastmodified ASC`;
    const commentTimes = new Map<string, string>();
    for await (const hit of this.search(commentsCql)) {
      const pageId = hit.webui.match(/\/pages\/(\d+)/)?.[1] ?? hit.webui.match(/pageId=(\d+)/)?.[1];
      if (!pageId) continue;
      const latest = commentTimes.get(pageId);
      if (!latest || hit.lastModified > latest) commentTimes.set(pageId, hit.lastModified);
    }
    for (const [pageId, at] of commentTimes) {
      const known = this.state.pages[pageId];
      if (known?.outOfScope || this.excludePages.has(pageId)) continue;
      if (!known?.commentsAt || at > known.commentsAt) wanted.add(pageId);
    }

    await this.syncPages(Array.from(wanted), commentTimes);
    space.initialized = true;
    space.lastRunAt = this.runAt.toISOString();
  }

  private async syncPages(ids: string[], commentTimes = new Map<string, string>()): Promise<void> {
    for (let i = 0; i < ids.length; i += BATCH) {
      const fetched: FetchedPage[] = [];
      for (const id of ids.slice(i, i + BATCH)) {
        try {
          const page = await this.fetchPage(id);
          if (page) fetched.push(page);
        } catch (error) {
          this.warn(`page ${id} failed`, error);
        }
      }
      for (const page of fetched) this.registerTemplateLines(page);
      for (const page of fetched) {
        try {
          await this.writePage(page, commentTimes.get(page.id));
        } catch (error) {
          this.warn(`page ${page.id} write failed`, error);
        }
      }
      this.persist();
    }
  }

  private async fetchPage(id: string): Promise<FetchedPage | undefined> {
    let data: any;
    try {
      data = await this.call('getConfluenceContent', {
        contentId: id,
        detail: 'full',
        content_format: 'html',
      });
    } catch (error) {
      if (isNotFound(error)) {
        this.markPageDeleted(id);
        return undefined;
      }
      throw error;
    }
    const type = String(data?.type ?? '');
    const space = this.spaceKeyById(data?.spaceId);
    if (
      !CONTENT_TYPES.includes(type) ||
      (data?.status && data.status !== 'current') ||
      !space ||
      !this.config.spaces.includes(space)
    ) {
      this.markPageDeleted(id);
      return undefined;
    }

    const ancestorsPage = await this.read('getConfluenceContentAncestors', { contentId: id });
    const ancestors: any[] = Array.isArray(ancestorsPage?.results) ? ancestorsPage.results : [];

    const labelsPage = await this.read('getConfluenceContentLabels', { contentId: id, limit: 250 });
    const labels: string[] = (Array.isArray(labelsPage?.results) ? labelsPage.results : [])
      .map((label: any) => label?.name)
      .filter((name: unknown): name is string => typeof name === 'string' && !!name);

    const comments: any[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.read('listConfluenceComments', {
        'content-id': id,
        'content-type': type,
        'include-replies': true,
        'body-format': 'html',
        limit: LIST_PAGE,
        ...(cursor ? { cursor } : {}),
      });
      const items: any[] = Array.isArray(page?.comments) ? page.comments : [];
      comments.push(...items);
      cursor = items.length ? cursorOf(page) : undefined;
    } while (cursor);

    const warnings: string[] = [];
    const pageLinks = new Set<string>();
    const html = typeof data?.body?.value === 'string' ? data.body.value : '';
    const markdown = confluenceHtmlToMarkdown(html, {
      infoEmojis: this.infoEmojis,
      pageLinks,
      warnings,
    });
    return { id, data, space, ancestors, labels, comments, markdown, warnings, pageLinks };
  }

  private registerTemplateLines(page: FetchedPage): void {
    const bySpace = (this.state.templates[page.space] ??= {});
    for (const line of new Set(templateCandidateLines(page.markdown, TEMPLATE_MIN_CHARS))) {
      const hash = sha256(line).slice(0, 16);
      const pages = (bySpace[hash] ??= []);
      if (!pages.includes(page.id) && pages.length < this.config.templateMinPages) {
        pages.push(page.id);
      }
    }
  }

  private isTemplateLine(space: string, line: string): boolean {
    if (line.length < TEMPLATE_MIN_CHARS) return false;
    const pages = this.state.templates[space]?.[sha256(line).slice(0, 16)];
    return !!pages && pages.length >= this.config.templateMinPages;
  }

  private async userName(accountId: unknown): Promise<string> {
    if (typeof accountId !== 'string' || !accountId) return 'unknown-user';
    const cached = this.users.users[accountId];
    if (cached) return cached;
    try {
      const user = await this.read('getJiraUser', { accountId });
      const name = typeof user?.displayName === 'string' ? user.displayName.trim() : '';
      if (name) {
        this.users.users[accountId] = name;
        return name;
      }
    } catch (error) {
      this.warn(`user ${accountId} lookup failed`, error);
    }
    return 'unknown-user';
  }

  private time(value: unknown): { stamp: string; frontmatter: string } | undefined {
    if (typeof value !== 'string' || !value) return undefined;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return undefined;
    const local = localTime(date, this.config.timezone);
    return {
      stamp: `${local.date} ${local.time}`,
      frontmatter: `${local.date} ${local.time} ${local.offset}`,
    };
  }

  private async renderComments(page: FetchedPage, mentionText: string[]): Promise<string> {
    const convert = (html: unknown): string =>
      typeof html === 'string'
        ? confluenceHtmlToMarkdown(html, {
            infoEmojis: this.infoEmojis,
            pageLinks: page.pageLinks,
            warnings: page.warnings,
          })
        : '';
    const blocks: string[] = [];
    const sorted = [...page.comments].sort((a, b) =>
      String(a?.createdAt ?? '').localeCompare(String(b?.createdAt ?? '')),
    );
    for (const comment of sorted) {
      const replies: any[] = Array.isArray(comment?.replies) ? comment.replies : [];
      const byParent = new Map<string, any[]>();
      for (const reply of replies) {
        const parent = String(reply?.parentCommentId ?? comment.id);
        (byParent.get(parent) ?? byParent.set(parent, []).get(parent)!).push(reply);
      }
      const renderOne = async (item: any, depth: number): Promise<string | undefined> => {
        const author = await this.userName(item?.authorAccountId);
        const body = convert(item?.body?.value);
        const childBlocks: string[] = [];
        const children = (byParent.get(String(item?.id)) ?? []).sort((a, b) =>
          String(a?.createdAt ?? '').localeCompare(String(b?.createdAt ?? '')),
        );
        for (const child of children) {
          const rendered = await renderOne(child, depth + 1);
          if (rendered) childBlocks.push(rendered);
        }
        if (this.skipCommentAuthors.has(author) || !body.trim()) {
          return childBlocks.length ? childBlocks.join('\n') : undefined;
        }
        mentionText.push(body);
        const meta = [`- [c${item.id}] ${author}`, this.time(item?.createdAt)?.stamp];
        if (depth === 0) {
          meta.push(item?.commentType === 'inline' ? 'inline' : 'footer');
          meta.push(item?.resolutionStatus === 'resolved' ? 'resolved' : 'open');
        }
        if (item?.updatedAt && item?.createdAt && item.updatedAt !== item.createdAt) {
          meta.push('edited');
        }
        const lines = [meta.filter(Boolean).join(' · ')];
        if (depth === 0 && item?.commentType === 'inline') {
          const selection =
            item?.inlineOriginalSelection ??
            item?.properties?.inlineOriginalSelection ??
            item?.properties?.['inline-original-selection'] ??
            item?.inlineProperties?.originalSelection ??
            item?.inlineProperties?.textSelection;
          if (typeof selection === 'string' && selection.trim()) {
            lines.push(indent(`> ${selection.trim().replace(/\n/g, '\n> ')}`, '  '));
          } else {
            page.warnings.push(`inline comment ${item.id} has no selected text`);
          }
        }
        lines.push(indent(body, '  '));
        const block = [lines.join('\n'), ...childBlocks.map((child) => indent(child, '  '))].join(
          '\n',
        );
        return block;
      };
      const rendered = await renderOne(comment, 0);
      if (rendered) blocks.push(rendered);
    }
    return blocks.join('\n');
  }

  private async writePage(page: FetchedPage, commentsAt?: string): Promise<void> {
    const { data, space, id } = page;
    const previous = this.state.pages[id];
    const relPath = `confluence/${folderName(space, this.state.spaces[space]?.name)}/${id}.md`;
    const title = String(data?.title ?? '').trim();
    const homepageId = this.state.spaces[space]?.homepageId;
    const ancestors = page.ancestors.filter(
      (ancestor) => ancestor?.id !== undefined && String(ancestor.id) !== homepageId,
    );
    for (const ancestor of ancestors) {
      const ancestorId = String(ancestor.id);
      if (!this.index.pages[ancestorId]) {
        this.index.pages[ancestorId] = {
          type: String(ancestor.type ?? 'page'),
          title: String(ancestor.title ?? ''),
          space,
        };
      }
    }
    const ancestorIds = ancestors.map((ancestor) => String(ancestor.id));
    const parent = ancestorIds[ancestorIds.length - 1];

    const outOfScope = this.scopeReason(
      space,
      id,
      page.ancestors.map((ancestor) => String(ancestor?.id)),
      title,
    );
    if (outOfScope) {
      if (previous?.file && !previous.deleted && this.store.markDeleted(previous.file, this.runAt)) {
        this.changes.deleted.push(previous.file);
      }
      this.state.pages[id] = { space, outOfScope: true };
      this.index.pages[id] = {
        type: String(data?.type ?? 'page'),
        title,
        space,
        ...(parent ? { parent } : {}),
        ...(ancestorIds.length ? { ancestors: ancestorIds } : {}),
        skipped: true,
      };
      return;
    }

    let content = removeLines(page.markdown, (line) => this.isTemplateLine(space, line));
    const mentionText: string[] = [content];
    let comments = await this.renderComments(page, mentionText);
    if (this.config.redactSecrets) {
      const redactedContent = redactSecrets(content);
      const redactedComments = redactSecrets(comments);
      content = redactedContent.markdown;
      comments = redactedComments.markdown;
      const count = redactedContent.count + redactedComments.count;
      if (count) this.warn(`page ${id}: ${count} secret value(s) redacted`);
    }
    const skipLabel = page.labels.some((label) => this.skipLabels.has(label.toLowerCase()));
    const empty = !hasContent(content) && !comments;

    for (const warning of page.warnings) this.warn(`page ${id}: ${warning}`);

    const indexEntry: PageIndexEntry = {
      type: String(data?.type ?? 'page'),
      title,
      space,
      ...(parent ? { parent } : {}),
      ...(ancestorIds.length ? { ancestors: ancestorIds } : {}),
    };

    if (previous?.file && previous.file !== relPath && !previous.deleted) {
      if (this.store.markDeleted(previous.file, this.runAt)) {
        this.changes.deleted.push(previous.file);
      }
    }

    const pageState: PageState = {
      space,
      lastModified: this.searchTime(data),
      version:
        typeof data?.metadata?.version?.number === 'number'
          ? data.metadata.version.number
          : undefined,
      commentsAt: commentsAt ?? previous?.commentsAt,
    };

    if (empty || skipLabel) {
      if (previous?.file && !previous.deleted && previous.file === relPath) {
        if (this.store.markDeleted(relPath, this.runAt)) this.changes.deleted.push(relPath);
      }
      this.warn(`page ${id} ${skipLabel ? 'has a skipped label' : 'is empty'}, not written`);
      this.state.pages[id] = { ...pageState, skipped: true };
      this.index.pages[id] = { ...indexEntry, skipped: true };
      return;
    }

    const mentions = extractMentions(mentionText.join('\n'), {
      projects: this.jiraProjects,
      gitlabUrl: this.config.gitlabUrl,
    });
    const slackIds = new Set(mentions.slack);
    for (const match of mentionText.join('\n').matchAll(/slack:([A-Z0-9]+)\/(\d+\.\d+)/g)) {
      slackIds.add(`slack:${match[1]}/${match[2]}`);
    }
    page.pageLinks.delete(id);

    const created = this.time(data?.metadata?.createdAt);
    const updated = this.time(data?.metadata?.version?.createdAt);
    const versionMessage = String(data?.metadata?.version?.message ?? '').trim();
    const frontmatter: Record<string, FrontmatterValue> = {
      kind: String(data?.type ?? 'page'),
      id,
      space,
      title: title || undefined,
      url: `${this.config.siteUrl}/wiki/spaces/${space}/pages/${id}`,
      ancestors: nonEmpty(
        ancestors.map((ancestor) => `${ancestor.id} ${String(ancestor.title ?? '').trim()}`.trim()),
      ),
      labels: nonEmpty(page.labels),
      author: await this.userName(data?.metadata?.authorId),
      last_editor:
        typeof data?.metadata?.version?.author?.displayName === 'string'
          ? data.metadata.version.author.displayName
          : await this.userName(data?.metadata?.version?.author?.accountId),
      created: created?.frontmatter,
      updated: updated?.frontmatter,
      version:
        typeof data?.metadata?.version?.number === 'number'
          ? data.metadata.version.number
          : undefined,
      version_message: versionMessage || undefined,
      links_confluence: nonEmpty(Array.from(page.pageLinks).sort()),
      mentions_jira: nonEmpty(mentions.jira),
      mentions_slack: nonEmpty(Array.from(slackIds).sort()),
      mentions_gitlab: nonEmpty(mentions.gitlab),
    };

    const sections = [`# ${title || id}`];
    if (content) sections.push(content);
    if (comments) {
      const heading = /^##\s+Comments\s*$/m.test(content)
        ? '## Confluence comments'
        : '## Comments';
      sections.push(`${heading}\n\n${comments}`);
    }
    const outcome = this.store.writeDocument(
      { relPath, source: 'confluence', frontmatter, body: `${sections.join('\n\n')}\n` },
      this.runAt,
    );
    if (outcome === 'added') this.changes.added.push(relPath);
    if (outcome === 'updated') this.changes.updated.push(relPath);
    this.state.pages[id] = { ...pageState, file: relPath };
    this.index.pages[id] = { ...indexEntry, file: relPath };
  }

  private searchTime(data: any): string | undefined {
    const at = data?.metadata?.version?.createdAt;
    if (typeof at !== 'string') return undefined;
    const date = new Date(at);
    if (Number.isNaN(date.getTime())) return undefined;
    return `${date.toISOString().slice(0, 19)}.000Z`;
  }

  private fullCheckDue(): boolean {
    const at = this.state.fullCheckAt;
    return (
      !at || this.runAt.getTime() - new Date(at).getTime() >= this.config.fullCheckHours * 3600_000
    );
  }

  private async fullCheck(): Promise<void> {
    const seen = new Map<string, number | undefined>();
    const checkedSpaces = new Set<string>();
    for (const key of this.config.spaces) {
      const spaceId = this.state.spaces[key]?.id;
      if (!spaceId) continue;
      for (const type of CONTENT_TYPES) {
        let cursor: string | undefined;
        do {
          const page = await this.read('listConfluenceContent', {
            type,
            spaceId,
            limit: LIST_PAGE,
            ...(cursor ? { cursor } : {}),
          });
          const results: any[] = Array.isArray(page?.results) ? page.results : [];
          for (const item of results) {
            if (item?.id !== undefined) seen.set(String(item.id), versionOf(item.snapshotToken));
          }
          cursor = results.length ? cursorOf(page) : undefined;
        } while (cursor);
      }
      checkedSpaces.add(key);
    }
    const refresh: string[] = [];
    for (const [id, page] of Object.entries(this.state.pages)) {
      if (page.deleted || page.outOfScope || !checkedSpaces.has(page.space)) continue;
      if (!seen.has(id)) {
        refresh.push(id);
        continue;
      }
      const version = seen.get(id);
      if (version !== undefined && page.version !== undefined && version !== page.version) {
        refresh.push(id);
      }
    }
    await this.syncPages(refresh);
  }

  private markPageDeleted(id: string): void {
    const page = this.state.pages[id];
    if (!page || page.deleted) return;
    if (page.file && this.store.markDeleted(page.file, this.runAt)) {
      this.changes.deleted.push(page.file);
    }
    page.deleted = true;
    const indexed = this.index.pages[id];
    if (indexed) indexed.deleted = true;
  }
}
