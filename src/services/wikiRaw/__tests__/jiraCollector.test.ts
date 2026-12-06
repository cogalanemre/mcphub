import fs from 'fs';
import os from 'os';
import path from 'path';
import { parseWikiRawConfig } from '../config.js';
import { JIRA_ISSUE_INDEX, JiraCollector } from '../jiraCollector.js';
import { RawStore } from '../store.js';

const ok = (data: unknown) => ({ content: [{ type: 'text', text: JSON.stringify({ data }) }] });
const fail = (statusCode: number, message: string) => ({
  content: [{ type: 'text', text: JSON.stringify({ error: true, message, statusCode }) }],
});

interface FakeIssue {
  id: string;
  key: string;
  updated: string;
  created: string;
  summary: string;
  description?: string;
  parent?: string;
  links?: Array<{ outward?: string; inward?: string }>;
  subtasks?: string[];
  attachments?: Array<{ id: string; filename: string; mimeType: string; size: number }>;
  comments?: Array<{
    id: string;
    author: string;
    body: string;
    created: string;
    parentId?: string;
  }>;
  customFields?: Record<string, unknown>;
}

const baseIssue = (overrides: Partial<FakeIssue> & Pick<FakeIssue, 'id' | 'key'>): FakeIssue => ({
  updated: '2026-12-04T10:47+0000',
  created: '2026-11-30T15:04+0000',
  summary: `${overrides.key} özeti`,
  ...overrides,
});

class FakeJira {
  issues = new Map<string, FakeIssue>();
  calls: Array<{ tool: string; args: any }> = [];

  add(issue: FakeIssue): void {
    this.issues.set(issue.key, issue);
  }

  private find(key: string): FakeIssue | undefined {
    return (
      this.issues.get(key) ?? Array.from(this.issues.values()).find((issue) => issue.id === key)
    );
  }

  callTool = async (tool: string, args: any): Promise<any> => {
    this.calls.push({ tool, args });
    if (tool === 'searchJiraIssuesUsingJql') {
      const jql: string = args.jql;
      let hits = Array.from(this.issues.values());
      const project = jql.match(/project = "([A-Z]+)"/)?.[1];
      if (project) hits = hits.filter((issue) => issue.key.startsWith(`${project}-`));
      const since = jql.match(/created >= "(\d{4}-\d{2}-\d{2})"/)?.[1];
      if (since) hits = hits.filter((issue) => issue.created.slice(0, 10) >= since);
      const keys = jql.match(/key in \(([^)]+)\)/)?.[1];
      if (keys) {
        const wanted = new Set(keys.split(',').map((key) => key.trim().replace(/"/g, '')));
        hits = hits.filter((issue) => wanted.has(issue.key));
      }
      const ids = jql.match(/id in \(([^)]+)\)/)?.[1];
      if (ids) {
        const wanted = new Set(ids.split(',').map((id) => id.trim()));
        hits = hits.filter((issue) => wanted.has(issue.id));
      }
      return ok({
        isLast: true,
        issues: hits.map((issue) => ({
          id: issue.id,
          key: issue.key,
          fields: { updated: issue.updated },
        })),
      });
    }
    if (tool === 'getJiraIssue') {
      const issue = this.find(args.issueIdOrKey);
      if (!issue) return fail(404, 'Issue does not exist');
      if (args.view === 'evidence') {
        return ok({
          id: issue.id,
          key: issue.key,
          fields: {
            summary: issue.summary,
            description: issue.description,
            status: { name: 'In Development' },
            issuetype: { name: 'Talep' },
            priority: { name: 'Medium' },
            reporter: { displayName: 'Dilan Çetinkaya' },
            assignee: { displayName: 'Celil Çamur' },
            labels: [],
            created: issue.created,
            updated: issue.updated,
            ...(issue.parent ? { parent: { key: issue.parent } } : {}),
            issuelinks: (issue.links ?? []).map((link) =>
              link.outward
                ? {
                    type: { inward: 'is blocked by', outward: 'blocks' },
                    outwardIssue: { key: link.outward },
                  }
                : {
                    type: { inward: 'is blocked by', outward: 'blocks' },
                    inwardIssue: { key: link.inward },
                  },
            ),
            customFields: issue.customFields ?? {},
          },
        });
      }
      return ok({
        id: issue.id,
        key: issue.key,
        fields: {
          creator: { displayName: 'Dilan Çetinkaya' },
          project: { key: issue.key.split('-')[0] },
          subtasks: (issue.subtasks ?? []).map((key) => ({ key })),
          attachment: issue.attachments ?? [],
        },
      });
    }
    if (tool === 'executeRead') {
      const inputs = args.inputs ?? {};
      switch (args.name) {
        case 'listJiraProjects':
          return ok({ isLast: true, values: [{ key: 'DJ' }, { key: 'CAT' }, { key: 'EPTTDES' }] });
        case 'listJiraIssueComments': {
          const issue = this.find(inputs.issueIdOrKey)!;
          return ok({
            isLast: true,
            comments: (issue.comments ?? []).map((comment) => ({
              id: comment.id,
              author: { displayName: comment.author },
              body: comment.body,
              created: comment.created,
              ...(comment.parentId ? { parentId: comment.parentId } : {}),
            })),
          });
        }
        case 'listJiraIssueRemoteIssueLinks':
          return ok([]);
      }
    }
    return fail(400, `unexpected call ${tool} ${args.name ?? ''}`);
  };
}

const makeConfig = (overrides: Record<string, unknown> = {}) =>
  parseWikiRawConfig({
    outputDir: '/tmp/unused',
    jira: {
      siteUrl: 'https://pttemteknoloji.atlassian.net',
      projects: ['DJ'],
      since: '2026-01-01',
      requestDelayMs: 0,
      linkOnlyProjects: ['EPTTDES'],
      gitlabUrl: 'https://gitlab.pttavm.com',
      ...overrides,
    },
  }).jira!;

describe('JiraCollector', () => {
  let dir: string;
  let store: RawStore;
  let jira: FakeJira;
  let now: Date;

  const collector = (config = makeConfig()) =>
    new JiraCollector(config, store, {
      callTool: jira.callTool,
      now: () => now,
      sleep: async () => undefined,
    });

  const read = (rel: string) => fs.readFileSync(path.join(dir, rel), 'utf8');

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jira-raw-'));
    store = new RawStore(dir);
    jira = new FakeJira();
    now = new Date('2026-12-04T12:00:00Z');
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('writes an issue with comments, attachments, links and mentions', async () => {
    jira.add(
      baseIssue({
        id: '165930',
        key: 'DJ-3376',
        parent: 'DJ-2072',
        description:
          '<p>Referans: EPTTDES-61355. Konu: https://pttemyazilim.slack.com/archives/C08CBED9TMJ/p1795591096606269?thread_ts=1792579401.523269</p>',
        links: [{ outward: 'EPTTDES-61355' }, { inward: 'CAT-1590' }],
        subtasks: ['DJ-3400'],
        attachments: [{ id: '144583', filename: 'shot.png', mimeType: 'image/png', size: 2048 }],
        comments: [
          {
            id: '1',
            author: 'Automation for Jira',
            body: 'AI Reviewer bekleniyor',
            created: '2026-12-02T07:49+0000',
          },
          {
            id: '2',
            author: 'Emre Ekerbiçer',
            body:
              '<p><span data-type="mention">@Dilan Çetinkaya</span> cr ok, branch https://gitlab.pttavm.com/discovery-team/product_consumers/-/merge_requests/412</p>' +
              '<figure data-type="media-single"><div data-type="media" data-id="uuid" data-alt="shot.png"></div></figure>',
            created: '2026-12-04T08:10+0000',
          },
          {
            id: '3',
            author: 'Dilan Çetinkaya',
            body: 'teşekkürler',
            created: '2026-12-04T08:20+0000',
            parentId: '2',
          },
        ],
        customFields: {
          'Story Points': { id: 'customfield_10041', value: 1 },
          Hardware: { id: 'customfield_11961', value: [] },
          Özet: {
            id: 'customfield_11124',
            value: '<p>[Sorun özeti]</p><p>[Mevcut Durum (As-Is)]</p>',
          },
          Ortam: { id: 'customfield_20000', value: { value: 'Prod' } },
        },
      }),
    );
    jira.add(
      baseIssue({
        id: '79724',
        key: 'DJ-2072',
        created: '2025-07-01T06:42+0000',
        updated: '2025-07-14T06:42+0000',
        summary: 'KANAL TALEPLERİ',
      }),
    );
    jira.add(baseIssue({ id: '170000', key: 'CAT-1590', summary: 'Katalog işi' }));
    jira.add(baseIssue({ id: '165999', key: 'DJ-3400', parent: 'DJ-3376' }));

    const changes = await collector().run();

    const file = read('jira/DJ/DJ-3376.md');
    expect(file).toContain('key: DJ-3376');
    expect(file).toContain('creator: "Dilan Çetinkaya"');
    expect(file).toContain('parent: DJ-2072');
    expect(file).toContain('  - blocks EPTTDES-61355');
    expect(file).toContain('  - is blocked by CAT-1590');
    expect(file).toContain('  - DJ-3400');
    expect(file).toContain('attachments:\n  - shot.png');
    expect(file).toContain('  - slack:C08CBED9TMJ/1792579401.523269');
    expect(file).toContain('  - "discovery-team/product_consumers!412"');
    expect(file).not.toContain('mentions_jira');
    expect(file).toContain('fetched_via: jql');
    expect(file).toContain('- **Ortam:** Prod');
    expect(file).not.toContain('Story Points');
    expect(file).not.toContain('Sorun özeti');
    expect(file).not.toContain('AI Reviewer bekleniyor');
    expect(file).toContain('### Emre Ekerbiçer · 2026-12-04 11:10 · comment-2');
    expect(file).toContain('[ek: shot.png]');
    expect(file).toContain('- shot.png (image/png, 2 KB)');
    expect(file).toContain('### Dilan Çetinkaya · 2026-12-04 11:20 · comment-3 · yanıt: comment-2');
    expect(file).not.toContain('## Geçmiş');
    expect(jira.calls.some((call) => call.args?.name === 'downloadJiraIssueAttachment')).toBe(
      false,
    );
    expect(fs.existsSync(path.join(dir, 'jira/_assets'))).toBe(false);

    expect(fs.existsSync(path.join(dir, 'jira/DJ/DJ-2072.md'))).toBe(false);
    expect(read('jira/CAT/CAT-1590.md')).toContain('fetched_via: link');
    expect(fs.existsSync(path.join(dir, 'jira/EPTTDES/EPTTDES-61355.md'))).toBe(false);

    const index = JSON.parse(read(JIRA_ISSUE_INDEX));
    expect(index.issues['DJ-2072']).toBeUndefined();
    expect(index.issues['DJ-3376'].children).toEqual(['DJ-3400']);
    expect(changes.warnings).toEqual([]);
    expect(read('log.md')).toContain('jira sync');
  });

  it('skips unchanged issues and refetches changed ones', async () => {
    jira.add(baseIssue({ id: '1', key: 'DJ-1' }));
    await collector().run();
    const firstCalls = jira.calls.filter((call) => call.tool === 'getJiraIssue').length;

    now = new Date('2026-12-04T13:00:00Z');
    jira.calls = [];
    await collector().run();
    expect(jira.calls.filter((call) => call.tool === 'getJiraIssue')).toHaveLength(0);
    const search = jira.calls.find((call) => call.tool === 'searchJiraIssuesUsingJql');
    expect(search?.args.jql).toContain('updated >= -3d');

    jira.add(
      baseIssue({ id: '1', key: 'DJ-1', updated: '2026-12-04T13:30+0000', summary: 'yeni başlık' }),
    );
    now = new Date('2026-12-04T14:00:00Z');
    const changes = await collector().run();
    expect(changes.updated).toContain('jira/DJ/DJ-1.md');
    expect(read('jira/DJ/DJ-1.md')).toContain('# DJ-1 yeni başlık');
    expect(firstCalls).toBe(2);
  });

  it('marks deleted issues during the full check', async () => {
    jira.add(baseIssue({ id: '1', key: 'DJ-1' }));
    await collector().run();
    jira.issues.delete('DJ-1');
    now = new Date('2026-12-05T13:00:00Z');
    const changes = await collector().run();
    expect(changes.deleted).toEqual(['jira/DJ/DJ-1.md']);
    expect(read('jira/DJ/DJ-1.md')).toContain('deleted: true');
  });

  it('treats repeated long custom field values as templates', async () => {
    const template =
      '<p>1. Problem: Hangi problemi çözüyoruz?</p><p>2. Kullanıcı Grubu: Kim kullanacak, kaç ekip etkilenir?</p>';
    for (const n of [1, 2, 3, 4]) {
      jira.add(
        baseIssue({
          id: String(n),
          key: `DJ-${n}`,
          customFields: { 'Tooling Summary': { id: 'customfield_11338', value: template } },
        }),
      );
    }
    await collector(makeConfig({ templateMinIssues: 2 })).run();
    expect(read('jira/DJ/DJ-3.md')).not.toContain('Tooling Summary');
    expect(read('jira/DJ/DJ-4.md')).not.toContain('Tooling Summary');
  });
});
