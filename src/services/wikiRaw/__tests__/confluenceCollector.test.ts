import fs from 'fs';
import os from 'os';
import path from 'path';
import { parseWikiRawConfig } from '../config.js';
import {
  ATLASSIAN_USER_INDEX,
  CONFLUENCE_PAGE_INDEX,
  ConfluenceCollector,
} from '../confluenceCollector.js';
import { RawStore } from '../store.js';

const ok = (data: unknown) => ({ content: [{ type: 'text', text: JSON.stringify({ data }) }] });
const fail = (statusCode: number, message: string) => ({
  content: [{ type: 'text', text: JSON.stringify({ error: true, message, statusCode }) }],
});

interface FakeComment {
  id: string;
  author: string;
  body: string;
  createdAt: string;
  commentType?: 'footer' | 'inline';
  resolutionStatus?: 'open' | 'resolved';
  inlineOriginalSelection?: string;
  replies?: Array<{ id: string; author: string; body: string; createdAt: string }>;
}

interface FakePage {
  id: string;
  title: string;
  spaceId: string;
  html: string;
  version: number;
  modified: string;
  ancestors?: Array<{ id: string; type: string; title: string }>;
  labels?: string[];
  comments?: FakeComment[];
}

class FakeConfluence {
  pages = new Map<string, FakePage>();
  calls: Array<{ tool: string; args: any }> = [];
  users: Record<string, string> = { u1: 'Hakan Durna', u2: 'Ozan Ertürk', u3: 'Ayberk U' };

  add(page: FakePage): void {
    this.pages.set(page.id, page);
  }

  private spaceKey(spaceId: string): string {
    return spaceId === '100' ? 'IM' : 'OTHER';
  }

  callTool = async (tool: string, args: any): Promise<any> => {
    this.calls.push({ tool, args });
    if (tool === 'searchConfluence') {
      const cql: string = args.cql;
      const since = cql.match(/lastmodified >= "([^"]+)"/)?.[1] ?? '0000';
      if (cql.includes('type = comment')) {
        const hits = Array.from(this.pages.values()).flatMap((page) =>
          (page.comments ?? [])
            .filter((comment) => comment.createdAt.slice(0, 10) >= since)
            .map((comment) => ({
              content: {
                id: comment.id,
                type: 'comment',
                _links: { webui: `/spaces/IM/pages/${page.id}/x?focusedCommentId=${comment.id}` },
              },
              lastModified: comment.createdAt,
            })),
        );
        return ok({ results: hits, _links: {} });
      }
      const hits = Array.from(this.pages.values())
        .filter(
          (page) => this.spaceKey(page.spaceId) === 'IM' && page.modified.slice(0, 10) >= since,
        )
        .map((page) => ({
          content: {
            id: page.id,
            type: 'page',
            title: page.title,
            _links: { webui: `/spaces/IM/pages/${page.id}` },
          },
          lastModified: page.modified,
        }));
      return ok({ results: hits, _links: {} });
    }
    if (tool === 'getConfluenceContent') {
      const page = this.pages.get(args.contentId);
      if (!page) return fail(404, 'Content not found');
      return ok({
        id: page.id,
        type: 'page',
        title: page.title,
        status: 'current',
        spaceId: page.spaceId,
        body: { format: 'html', value: page.html },
        metadata: {
          createdAt: '2026-11-26T06:00:22.820Z',
          authorId: 'u1',
          version: {
            number: page.version,
            createdAt: page.modified.replace('.000Z', '.466Z'),
            author: { accountId: 'u2', displayName: 'Furkan Setbaşı' },
            message: page.version > 1 ? 'IM-243 güncellendi' : '',
          },
        },
      });
    }
    if (tool === 'executeRead') {
      const inputs = args.inputs ?? {};
      switch (args.name) {
        case 'listJiraProjects':
          return ok({ isLast: true, values: [{ key: 'IM' }, { key: 'AS' }] });
        case 'listConfluenceSpaces':
          return ok({
            results: [{ key: 'IM', id: '100', name: 'Incident Management', homepageId: '1' }],
          });
        case 'getConfluenceContentAncestors':
          return ok({
            results: [
              { id: '1', type: 'page', title: 'Home' },
              ...(this.pages.get(inputs.contentId)?.ancestors ?? []),
            ],
          });
        case 'getConfluenceContentLabels':
          return ok({
            results: (this.pages.get(inputs.contentId)?.labels ?? []).map((name) => ({ name })),
          });
        case 'listConfluenceComments':
          return ok({
            ok: true,
            comments: (this.pages.get(inputs['content-id'])?.comments ?? []).map((comment) => ({
              id: comment.id,
              commentType: comment.commentType ?? 'footer',
              resolutionStatus: comment.resolutionStatus ?? 'open',
              authorAccountId: comment.author,
              createdAt: comment.createdAt,
              updatedAt: comment.createdAt,
              inlineOriginalSelection: comment.inlineOriginalSelection,
              body: { format: 'html', value: comment.body },
              replies: (comment.replies ?? []).map((reply) => ({
                id: reply.id,
                parentCommentId: comment.id,
                authorAccountId: reply.author,
                createdAt: reply.createdAt,
                updatedAt: reply.createdAt,
                body: { format: 'html', value: reply.body },
              })),
            })),
          });
        case 'getJiraUser':
          return this.users[inputs.accountId]
            ? ok({ accountId: inputs.accountId, displayName: this.users[inputs.accountId] })
            : fail(404, 'user not found');
        case 'listConfluenceContent':
          return ok({
            results:
              inputs.type === 'page'
                ? Array.from(this.pages.values())
                    .filter((page) => page.spaceId === inputs.spaceId)
                    .map((page) => ({ id: page.id, snapshotToken: `v:${page.version}` }))
                : [],
            _links: {},
          });
      }
    }
    return fail(400, `unexpected call ${tool} ${args.name ?? ''}`);
  };
}

const makeConfig = (overrides: Record<string, unknown> = {}) =>
  parseWikiRawConfig({
    outputDir: '/tmp/unused',
    confluence: {
      siteUrl: 'https://pttemteknoloji.atlassian.net',
      spaces: ['IM'],
      since: '2026-01-01',
      requestDelayMs: 0,
      templateMinPages: 2,
      gitlabUrl: 'https://gitlab.pttavm.com',
      ...overrides,
    },
  }).confluence!;

const postmortem = (detail: string) =>
  '<table><thead><tr><th><p>Instructions</p></th><th><p>Report</p></th></tr></thead><tbody>' +
  `<tr><td><h3>Impact</h3><p>Incident Impact Detayları ( Etkilenen müşteriler…)</p></td><td><p>${detail}</p><ul><li><p>madde</p></li></ul></td></tr>` +
  '</tbody></table>';

describe('ConfluenceCollector', () => {
  let dir: string;
  let store: RawStore;
  let confluence: FakeConfluence;
  let now: Date;

  const collector = (config = makeConfig()) =>
    new ConfluenceCollector(config, store, {
      callTool: confluence.callTool,
      now: () => now,
      sleep: async () => undefined,
    });

  const read = (rel: string) => fs.readFileSync(path.join(dir, rel), 'utf8');

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'confluence-raw-'));
    store = new RawStore(dir);
    confluence = new FakeConfluence();
    now = new Date('2026-12-05T09:00:00Z');
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('writes a page with frontmatter, comments, links and mentions', async () => {
    confluence.add({
      id: '1625686017',
      title: 'Sipariş detayı hatası',
      spaceId: '100',
      version: 3,
      modified: '2026-12-02T08:31:30.000Z',
      ancestors: [{ id: '1598947332', type: 'folder', title: 'Kasım - 2026' }],
      labels: ['postmortem'],
      html:
        '<p>Bkz. <a href="https://pttemteknoloji.atlassian.net/browse/AS-906">AS-906</a> ve ' +
        '<a href="https://pttemteknoloji.atlassian.net/wiki/spaces/IM/pages/42">Önceki olay</a>. ' +
        '<a href="https://pttemyazilim.slack.com/archives/C0A5MJ5T7L4/p1795182093798789">https://pttemyazilim.slack.com/archives/C0A5MJ5T7L4/p1795182093798789</a></p>' +
        '<figure data-type="media-single"><div data-type="media" data-id="m" data-alt="grafik.png"></div></figure>',
      comments: [
        {
          id: '900',
          author: 'u2',
          body: '<p>Çıkış IP listesi nerede?</p>',
          createdAt: '2026-11-05T08:04:28.535Z',
          replies: [
            {
              id: '901',
              author: 'u3',
              body: '<p>DC 88.255.136.64/26</p>',
              createdAt: '2026-11-05T08:39:02.004Z',
            },
          ],
        },
        {
          id: '902',
          author: 'u2',
          body: '<p>Bu giriş mi?</p>',
          createdAt: '2026-11-06T08:00:00.000Z',
          commentType: 'inline',
          resolutionStatus: 'resolved',
          inlineOriginalSelection: '212.175.118.129/32',
        },
      ],
    });

    const changes = await collector().run();

    const file = read('confluence/IM/1625686017.md');
    expect(file).toContain('kind: page');
    expect(file).toContain('id: "1625686017"');
    expect(file).toContain(
      'url: https://pttemteknoloji.atlassian.net/wiki/spaces/IM/pages/1625686017',
    );
    expect(file).toContain('ancestors:\n  - "1598947332 Kasım - 2026"');
    expect(file).not.toContain('Home');
    expect(file).toContain('labels:\n  - postmortem');
    expect(file).toContain('author: Hakan Durna');
    expect(file).toContain('last_editor: "Furkan Setbaşı"');
    expect(file).toContain('updated: 2026-12-02 11:31 +03');
    expect(file).toContain('version: 3');
    expect(file).toContain('version_message: "IM-243 güncellendi"');
    expect(file).toContain('links_confluence:\n  - "42"');
    expect(file).toContain('mentions_jira:\n  - AS-906');
    expect(file).toContain('mentions_slack:\n  - slack:C0A5MJ5T7L4/1795182093.798789');
    expect(file).toContain(
      '# Sipariş detayı hatası\n\nBkz. AS-906 ve [Önceki olay](confluence:42).',
    );
    expect(file).toContain('[resim: grafik.png]');
    expect(file).toContain(
      '## Comments\n\n- [c900] Ozan Ertürk · 2026-11-05 11:04 · footer · open\n  Çıkış IP listesi nerede?\n  - [c901] Ayberk U · 2026-11-05 11:39\n    DC 88.255.136.64/26',
    );
    expect(file).toContain(
      '- [c902] Ozan Ertürk · 2026-11-06 11:00 · inline · resolved\n  > 212.175.118.129/32\n  Bu giriş mi?',
    );
    expect(changes.added).toEqual(['confluence/IM/1625686017.md']);

    const index = JSON.parse(read(CONFLUENCE_PAGE_INDEX));
    expect(index.pages['1625686017']).toMatchObject({ parent: '1598947332', space: 'IM' });
    expect(index.pages['1598947332']).toMatchObject({
      type: 'folder',
      children: ['1625686017'],
    });
    expect(JSON.parse(read(ATLASSIAN_USER_INDEX)).users.u1).toBe('Hakan Durna');
  });

  it('skips unchanged pages on the next run and refetches pages with new comments', async () => {
    confluence.add({
      id: '10',
      title: 'Sayfa',
      spaceId: '100',
      version: 1,
      modified: '2026-12-01T08:00:00.000Z',
      html: '<p>İçerik</p>',
    });
    await collector().run();
    confluence.calls = [];
    now = new Date('2026-12-05T10:00:00Z');
    await collector().run();
    expect(confluence.calls.some((call) => call.tool === 'getConfluenceContent')).toBe(false);

    confluence.pages.get('10')!.comments = [
      { id: '50', author: 'u2', body: '<p>Yeni yorum</p>', createdAt: '2026-12-05T09:30:00.000Z' },
    ];
    now = new Date('2026-12-05T11:00:00Z');
    const changes = await collector().run();
    expect(changes.updated).toEqual(['confluence/IM/10.md']);
    expect(read('confluence/IM/10.md')).toContain('Yeni yorum');
  });

  it('removes template lines repeated across pages and skips empty pages', async () => {
    confluence.add({
      id: '11',
      title: 'Olay A',
      spaceId: '100',
      version: 1,
      modified: '2026-12-01T08:00:00.000Z',
      html: postmortem('A detay'),
    });
    confluence.add({
      id: '12',
      title: 'Olay B',
      spaceId: '100',
      version: 1,
      modified: '2026-12-01T09:00:00.000Z',
      html: postmortem('B detay'),
    });
    confluence.add({
      id: '13',
      title: 'Bölüm',
      spaceId: '100',
      version: 1,
      modified: '2026-12-01T10:00:00.000Z',
      html:
        '<div data-type="extension" data-extension-key="children"></div><p> </p>' +
        '<figure data-type="media-single"><div data-type="media" data-alt="a.png"></div></figure>',
    });

    const changes = await collector().run();

    const a = read('confluence/IM/11.md');
    expect(a).toContain('### Impact\n\nA detay\n\n- madde');
    expect(a).not.toContain('Incident Impact Detayları');
    expect(fs.existsSync(path.join(dir, 'confluence/IM/13.md'))).toBe(false);
    expect(changes.warnings).toContain('page 13 is empty, not written');
    expect(JSON.parse(read(CONFLUENCE_PAGE_INDEX)).pages['13']).toMatchObject({ skipped: true });
  });

  it('marks deleted pages and pages that become empty', async () => {
    confluence.add({
      id: '20',
      title: 'Silinecek',
      spaceId: '100',
      version: 1,
      modified: '2026-12-01T08:00:00.000Z',
      html: '<p>İçerik</p>',
    });
    confluence.add({
      id: '21',
      title: 'Boşalacak',
      spaceId: '100',
      version: 1,
      modified: '2026-12-01T08:00:00.000Z',
      html: '<p>İçerik</p>',
    });
    await collector().run();

    confluence.pages.delete('20');
    Object.assign(confluence.pages.get('21')!, {
      version: 2,
      modified: '2026-12-06T08:00:00.000Z',
      html: '<p> </p>',
    });
    now = new Date('2026-12-06T10:00:00Z');
    const changes = await collector().run();

    expect(changes.deleted.sort()).toEqual(['confluence/IM/20.md', 'confluence/IM/21.md']);
    expect(read('confluence/IM/20.md')).toContain('deleted: true');
    expect(read('confluence/IM/21.md')).toContain('deleted: true');
  });

  it('skips pages with a skipped label', async () => {
    confluence.add({
      id: '30',
      title: 'Taslak',
      spaceId: '100',
      version: 1,
      modified: '2026-12-01T08:00:00.000Z',
      labels: ['arsiv'],
      html: '<p>İçerik</p>',
    });
    await collector(makeConfig({ skipLabels: ['ARSIV'] })).run();
    expect(fs.existsSync(path.join(dir, 'confluence/IM/30.md'))).toBe(false);
  });

  it('collects only pages inside the configured folders and titles', async () => {
    const page = (id: string, title: string, ancestors: string[]) =>
      confluence.add({
        id,
        title,
        spaceId: '100',
        version: 1,
        modified: '2026-12-01T08:00:00.000Z',
        ancestors: ancestors.map((ancestor) => ({ id: ancestor, type: 'folder', title: ancestor })),
        html: `<p>Sayfa ${id}</p>`,
      });
    page('40', 'Servis dokümanı', ['500']);
    page('41', 'Sprint 3', ['500', '510']);
    page('42', 'Başka alan', ['700']);
    page('43', 'Ready2Sale Retrospective', ['500']);
    page('44', 'Grafana Prod', ['500']);
    await collector(
      makeConfig({
        scopes: { IM: { include: ['500'], exclude: ['510'] } },
        excludePages: ['44'],
        excludeTitlePatterns: ['retrospective'],
      }),
    ).run();

    const written = ['40', '41', '42', '43', '44'].filter((id) =>
      fs.existsSync(path.join(dir, `confluence/IM/${id}.md`)),
    );
    expect(written).toEqual(['40']);
    const search = confluence.calls.find(
      (call) => call.tool === 'searchConfluence' && !call.args.cql.includes('comment'),
    );
    expect(search?.args.cql).toContain(
      'AND (id in (500) OR ancestor in (500)) AND id not in (510, 44) AND ancestor not in (510)',
    );
    const fetched = confluence.calls
      .filter((call) => call.tool === 'getConfluenceContent')
      .map((call) => call.args.contentId);
    expect(fetched).not.toContain('43');
    expect(fetched).not.toContain('44');
  });

  it('marks written pages deleted when the scope narrows and rescans when it widens', async () => {
    confluence.add({
      id: '50',
      title: 'Runbook',
      spaceId: '100',
      version: 1,
      modified: '2026-03-01T08:00:00.000Z',
      ancestors: [{ id: '600', type: 'folder', title: 'Ops' }],
      html: '<p>Adımlar</p>',
    });
    await collector().run();
    expect(read('confluence/IM/50.md')).not.toContain('deleted: true');

    now = new Date('2026-12-06T09:00:00Z');
    await collector(makeConfig({ scopes: { IM: { exclude: ['600'] } } })).run();
    expect(read('confluence/IM/50.md')).toContain('deleted: true');

    now = new Date('2026-12-07T09:00:00Z');
    confluence.calls = [];
    await collector().run();
    const search = confluence.calls.find(
      (call) => call.tool === 'searchConfluence' && !call.args.cql.includes('comment'),
    );
    expect(search?.args.cql).toContain('lastmodified >= "2026-01-01"');
    expect(read('confluence/IM/50.md')).not.toContain('deleted: true');
  });

  it('redacts secret values in page bodies', async () => {
    confluence.add({
      id: '60',
      title: 'Environment',
      spaceId: '100',
      version: 1,
      modified: '2026-12-01T08:00:00.000Z',
      html:
        '<p>grafana: https://grafana.example.com<br/>username: developer<br/>password: XCJ6F18e42hkSP2n</p>' +
        '<table><tr><th>Ortam</th><th>Kullanıcı</th><th>Şifre</th></tr>' +
        '<tr><td>QA</td><td>admin</td><td>admin123</td></tr></table>',
    });
    await collector().run();
    const doc = read('confluence/IM/60.md');
    expect(doc).toContain('username: developer');
    expect(doc).toContain('password: [redacted]');
    expect(doc).toContain('| QA | admin | [redacted] |');
    expect(doc).not.toContain('XCJ6F18e42hkSP2n');
    expect(doc).not.toContain('admin123');
  });
});
