import fs from 'fs';
import os from 'os';
import path from 'path';
import { parseWikiRawConfig } from '../config.js';
import { SlackCollector } from '../slackCollector.js';
import { RawStore } from '../store.js';

const PNG_BASE64 = Buffer.from('fake-png').toString('base64');

const text = (payload: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(payload) }] });

interface FakeSlack {
  threadReplies: number;
  includeDayMessage: boolean;
}

const channelText = (slack: FakeSlack): string => {
  const blocks = [
    'Channel: #test-kanal (C1)',
    '',
    '=== Message from Ayşe <a@example.com> (U1) at 2026-12-03 15:00:00 +03 === ',
    'Message TS: 1796299200.000100',
    '> deploy nasıl yapılıyor?',
    `> Thread: ${slack.threadReplies} replies (latest: 2026-12-03 15:${10 + slack.threadReplies}:00 +03)`,
  ];
  if (slack.includeDayMessage) {
    blocks.push(
      '',
      '=== Message from Mehmet <m@example.com> (U2) at 2026-12-03 14:00:00 +03 === ',
      'Message TS: 1796295600.000200',
      '> yeni review akışı',
      '> Reactions: white_check_mark (2), rocket (1)',
      '> Files: shot.png (ID: F1, image/png, 1.0 KB)',
    );
  }
  return blocks.join('\n');
};

const threadText = (slack: FakeSlack): string => {
  const lines = [
    '=== THREAD PARENT MESSAGE ===',
    'From: Ayşe <a@example.com> (U1)',
    'Time: 2026-12-03 15:00:00 +03',
    'Message TS: 1796299200.000100',
    '> deploy nasıl yapılıyor?',
    '',
    `=== THREAD REPLIES (${slack.threadReplies} total) ===`,
  ];
  for (let i = 1; i <= slack.threadReplies; i++) {
    lines.push(
      '',
      `--- Reply ${i} of ${slack.threadReplies} ---`,
      'From: Veli <v@example.com> (U3)',
      `Time: 2026-12-03 15:${10 + i}:00 +03`,
      `Message TS: 17962998${10 + i}.000000`,
      `> cevap ${i}`,
    );
  }
  return lines.join('\n');
};

describe('SlackCollector', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-raw-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('writes thread, day and asset files and tracks changes across runs', async () => {
    const config = parseWikiRawConfig({
      outputDir: dir,
      slack: {
        channels: ['C1'],
        requestDelayMs: 0,
        workspaceUrl: 'https://example.slack.com/',
        reactions: { userEmojis: ['white_check_mark'], userMaxCount: 5 },
      },
    }).slack!;
    const slack: FakeSlack = { threadReplies: 2, includeDayMessage: true };
    const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
    const callTool = async (tool: string, args: Record<string, unknown>) => {
      calls.push({ tool, args });
      switch (tool) {
        case 'slack_list_user_channels':
          return text({
            result:
              '## My Channels\n\n### #test-kanal\n- **ID:** C1\n- **Type:** Private Channel\n- **Archived:** No\n',
          });
        case 'slack_read_channel':
          return text({ messages: channelText(slack), pagination_info: 'no more' });
        case 'slack_read_thread':
          return text({ messages: threadText(slack), pagination_info: 'no more' });
        case 'slack_get_reactions':
          return text({
            result: ':white_check_mark: × 2 — Ali (U4), Can (U5)\n:rocket: × 1 — Ali (U4)',
          });
        case 'slack_read_file':
          return {
            content: [
              { type: 'text', text: 'File ID: F1' },
              { type: 'image', data: PNG_BASE64, mimeType: 'image/png' },
            ],
          };
        default:
          throw new Error(`unexpected tool ${tool}`);
      }
    };
    let now = new Date('2026-12-03T13:00:00Z');
    const collector = () =>
      new SlackCollector(config, new RawStore(dir), {
        callTool,
        now: () => now,
        sleep: async () => {},
      });

    const first = await collector().run();
    const threadFile = 'slack/test-kanal/2026-12-03-1796299200.000100.md';
    const dayFile = 'slack/test-kanal/2026-12-03.md';
    expect(first.added.sort()).toEqual(['slack/_assets/F1.png', dayFile, threadFile].sort());
    expect(first.warnings).toEqual([]);

    const backfillCall = calls.find((call) => call.tool === 'slack_read_channel')!;
    expect(backfillCall.args.oldest).toBe(
      (new Date('2026-09-03T21:00:00Z').getTime() / 1000).toFixed(6),
    );

    const thread = fs.readFileSync(path.join(dir, threadFile), 'utf8');
    expect(thread).toMatch(
      /^---\nkind: thread\nthread_id: slack:C1\/1796299200\.000100\ndate: 2026-12-03\nspan: 2026-12-03 15:00 – 2026-12-03 15:10 \+03\nreply_count: 2\ncontent_hash: sha256:[0-9a-f]{64}\n---\n/,
    );
    expect(thread).not.toContain('deleted');
    expect(thread.split('---\n')[2]).toBe(
      [
        '[15:00 1796299200.000100] Ayşe: deploy nasıl yapılıyor?',
        '[15:10 1796299811.000000] Veli: cevap 1',
        '[15:10 1796299812.000000] Veli: cevap 2',
        '',
      ].join('\n'),
    );

    const day = fs.readFileSync(path.join(dir, dayFile), 'utf8');
    expect(day).toContain('kind: day\nchannel_id: C1\ndate: 2026-12-03\nmessage_count: 1\n');
    expect(day).toContain(
      [
        '[14:00 1796295600.000200] Mehmet: yeni review akışı',
        '  files: ![shot.png](../_assets/F1.png)',
        '  reactions: white_check_mark 2 (Ali, Can), rocket 1',
      ].join('\n'),
    );
    expect(fs.readFileSync(path.join(dir, 'slack/_assets/F1.png'))).toEqual(
      Buffer.from('fake-png'),
    );

    const index = JSON.parse(
      fs.readFileSync(path.join(dir, '_index/slack-messages.json'), 'utf8'),
    ).messages;
    expect(index['slack:C1/1796299812.000000']).toMatchObject({
      file: threadFile,
      thread_id: 'slack:C1/1796299200.000100',
    });
    expect(index['slack:C1/1796295600.000200']).toEqual({
      file: dayFile,
      channel_id: 'C1',
      at: '2026-12-03 14:00 +03',
    });

    const manifest = JSON.parse(fs.readFileSync(path.join(dir, '_manifest.json'), 'utf8'));
    expect(manifest.files[threadFile]).toMatchObject({ source: 'slack', deleted: false });
    const logAfterFirst = fs.readFileSync(path.join(dir, 'log.md'), 'utf8');
    expect(logAfterFirst).toContain('slack sync | added 3, updated 0, deleted 0, warnings 0');

    calls.length = 0;
    now = new Date('2026-12-03T13:30:00Z');
    const second = await collector().run();
    expect(second).toEqual({ added: [], updated: [], deleted: [], warnings: [] });
    expect(calls.map((call) => call.tool)).toEqual(['slack_read_channel']);
    expect(
      JSON.parse(fs.readFileSync(path.join(dir, '_index/slack-channels.json'), 'utf8')).channels,
    ).toEqual({
      C1: {
        name: 'test-kanal',
        type: 'Private Channel',
        archived: false,
        collected: true,
        folder: 'slack/test-kanal',
      },
    });
    expect(calls[0].args.oldest).toBe(
      (new Date('2026-11-25T21:00:00Z').getTime() / 1000).toFixed(6),
    );
    expect(fs.readFileSync(path.join(dir, 'log.md'), 'utf8')).toBe(logAfterFirst);

    slack.threadReplies = 3;
    slack.includeDayMessage = false;
    now = new Date('2026-12-03T14:00:00Z');
    const third = await collector().run();
    expect(third.updated).toEqual([threadFile]);
    expect(third.deleted).toEqual([dayFile]);
    expect(fs.readFileSync(path.join(dir, threadFile), 'utf8')).toContain('reply_count: 3');
    const indexAfter = JSON.parse(
      fs.readFileSync(path.join(dir, '_index/slack-messages.json'), 'utf8'),
    ).messages;
    expect(indexAfter['slack:C1/1796295600.000200']).toMatchObject({
      file: dayFile,
      deleted: true,
    });
    expect(indexAfter['slack:C1/1796299813.000000']).toMatchObject({ file: threadFile });
    const deletedDay = fs.readFileSync(path.join(dir, dayFile), 'utf8');
    expect(deletedDay).toContain('deleted: true\ndeleted_at: 2026-12-03 17:00 +03\n');
    expect(deletedDay).toContain('yeni review akışı');
    expect(
      JSON.parse(fs.readFileSync(path.join(dir, '_manifest.json'), 'utf8')).files[dayFile].deleted,
    ).toBe(true);
  });

  it('writes unparsed blocks as raw text with a warning', async () => {
    const config = parseWikiRawConfig({
      outputDir: dir,
      slack: { channels: ['C1'], requestDelayMs: 0 },
    }).slack!;
    const callTool = async () =>
      text({
        messages: 'Channel: #test-kanal (C1)\n\n=== Message from something unexpected',
        pagination_info: 'no more',
      });
    const changes = await new SlackCollector(config, new RawStore(dir), {
      callTool,
      now: () => new Date('2026-12-03T13:00:00Z'),
      sleep: async () => {},
    }).run();
    expect(changes.warnings[0]).toMatch(/could not be parsed/);
    expect(changes.added[0]).toMatch(/^slack\/test-kanal\/_unparsed\//);
  });

  it('retries rate limited calls and reports other errors as warnings', async () => {
    const config = parseWikiRawConfig({
      outputDir: dir,
      slack: { channels: ['C1', 'C2'], requestDelayMs: 0 },
    }).slack!;
    let attempts = 0;
    const callTool = async (tool: string, args: Record<string, unknown>) => {
      if (tool === 'slack_list_user_channels') return text({ result: '## My Channels' });
      if (args.channel_id === 'C2') throw new Error('channel_not_found');
      attempts++;
      if (attempts === 1)
        return { isError: true, content: [{ type: 'text', text: 'ratelimited' }] };
      return text({ messages: 'Channel: #ok (C1)', pagination_info: 'no more' });
    };
    const changes = await new SlackCollector(config, new RawStore(dir), {
      callTool,
      now: () => new Date('2026-12-03T13:00:00Z'),
      sleep: async () => {},
    }).run();
    expect(attempts).toBe(2);
    expect(changes.warnings).toEqual(['channel C2 failed: slack_read_channel: channel_not_found']);
  });
  it('drops bot, system and emoji-only messages and keeps broadcast replies only in the thread', async () => {
    const config = parseWikiRawConfig({
      outputDir: dir,
      slack: { channels: ['C1'], requestDelayMs: 0, userGroups: { S1: 'backend' } },
    }).slack!;
    const channel = [
      'Channel: #test-kanal (C1)',
      '',
      '=== Message from Jira (B1) at 2026-12-03 10:00:00 +03 === ',
      'Message TS: 1796281200.000100',
      '> Yeni talep',
      '> Thread: 2 replies (latest: 2026-12-03 10:06:00 +03)',
      '',
      '=== Message from Ali <a@example.com> (U1) at 2026-12-03 10:06:00 +03 === ',
      'Message TS: 1796281560.000300',
      '> bakıyorum <!subteam^S1>',
      '',
      '=== Message from Ali <a@example.com> (U1) at 2026-12-03 11:00:00 +03 === ',
      'Message TS: 1796284800.000400',
      '> :thumbsup::skin-tone-2:',
      '',
      '=== Message from Ali <a@example.com> (U1) at 2026-12-03 11:05:00 +03 === ',
      'Message TS: 1796285100.000500',
      '> Ali made updates to a canvas tab: F9',
      '',
      '=== Message from Can <c@example.com> (U2) at 2026-12-03 12:00:00 +03 === ',
      'Message TS: 1796288400.000600',
      '> bak <@U9>',
      '> Forwarded message from Veli (https://example.slack.com/archives/C2/p1796200000000100): *önemli* duyuru &amp; not — use slack_read_thread or slack_read_channel to read it in context',
      '> Reactions: pray (1), pray::skin-tone-2 (2)',
    ].join('\n');
    const thread = [
      '=== THREAD PARENT MESSAGE ===',
      'From: Jira (B1)',
      'Time: 2026-12-03 10:00:00 +03',
      'Message TS: 1796281200.000100',
      '> Yeni talep',
      '',
      '=== THREAD REPLIES (2 total) ===',
      '',
      '--- Reply 1 of 2 ---',
      'From: Can <c@example.com> (U2)',
      'Time: 2026-12-03 10:05:00 +03',
      'Message TS: 1796281500.000200',
      '> :eyes:',
      '',
      '--- Reply 2 of 2 ---',
      'From: Ali <a@example.com> (U1)',
      'Time: 2026-12-03 10:06:00 +03',
      'Message TS: 1796281560.000300',
      '> bakıyorum <!subteam^S1>',
    ].join('\n');
    const callTool = async (tool: string, args: Record<string, unknown>) => {
      if (tool === 'slack_list_user_channels') return text({ result: '## My Channels' });
      if (tool === 'slack_read_channel') return text({ messages: channel, pagination_info: 'x' });
      if (tool === 'slack_read_thread') return text({ messages: thread, pagination_info: 'x' });
      if (tool === 'slack_read_user_profile' && args.user_id === 'U9')
        return text({ result: 'User ID: U9\nDisplay Name: Zeynep\nReal Name: Zeynep K' });
      throw new Error(`unexpected tool ${tool}`);
    };
    const changes = await new SlackCollector(config, new RawStore(dir), {
      callTool,
      now: () => new Date('2026-12-03T13:00:00Z'),
      sleep: async () => {},
    }).run();
    expect(changes.warnings).toEqual([]);

    const threadBody = fs
      .readFileSync(path.join(dir, 'slack/test-kanal/2026-12-03-1796281200.000100.md'), 'utf8')
      .split('---\n');
    expect(threadBody[1]).toContain('reply_count: 1\n');
    expect(threadBody[2]).toBe('[10:06 1796281560.000300] Ali: bakıyorum @backend\n');

    const dayBody = fs
      .readFileSync(path.join(dir, 'slack/test-kanal/2026-12-03.md'), 'utf8')
      .split('---\n');
    expect(dayBody[1]).toContain('message_count: 1\n');
    expect(dayBody[2]).toBe(
      [
        '[12:00 1796288400.000600] Can: bak @Zeynep',
        '  > forwarded · Veli',
        '  > **önemli** duyuru & not [kesildi]',
        '  reactions: pray 3',
        '  refs: slack:C2/1796200000.000100',
        '',
      ].join('\n'),
    );
    const index = JSON.parse(
      fs.readFileSync(path.join(dir, '_index/slack-messages.json'), 'utf8'),
    ).messages;
    expect(Object.keys(index).sort()).toEqual([
      'slack:C1/1796281560.000300',
      'slack:C1/1796288400.000600',
    ]);
  });

  it('keeps only info emojis in reactions and text and resolves channel names', async () => {
    const config = parseWikiRawConfig({
      outputDir: dir,
      slack: {
        channels: ['C1'],
        requestDelayMs: 0,
        infoEmojis: ['white_check_mark', ':eyes:', 'warning'],
      },
    }).slack!;
    const channel = [
      'Channel: #test-kanal (C1)',
      '',
      '=== Message from Ali <a@example.com> (U1) at 2026-12-03 10:00:00 +03 === ',
      'Message TS: 1796281200.000100',
      '> :warning: <#C2> kanalına bakın :tada:',
      '> Reactions: white_check_mark (2), eyes::skin-tone-2 (1), crown (5)',
      '',
      '=== Message from Can <c@example.com> (U2) at 2026-12-03 10:05:00 +03 === ',
      'Message TS: 1796281500.000200',
      '> :eyes:',
      '> Reactions: fire (3)',
      '',
      '=== Message from Can <c@example.com> (U2) at 2026-12-03 10:06:00 +03 === ',
      'Message TS: 1796281560.000300',
      '> :joy:',
    ].join('\n');
    const list = [
      '## My Channels (showing 2, more results available)',
      '',
      '### #test-kanal',
      '- **ID:** C1',
      '- **Type:** Public Channel',
      '- **Archived:** No',
      '',
      '---',
      'Pagination: More results available. Use cursor: "abc"',
    ].join('\n');
    const nextList =
      '## My Channels\n\n### #duyuru\n- **ID:** C2\n- **Type:** Private Channel\n- **Archived:** Yes\n';
    const listCursors: unknown[] = [];
    const callTool = async (tool: string, args: Record<string, unknown>) => {
      if (tool === 'slack_list_user_channels') {
        listCursors.push(args.cursor);
        return text({ result: args.cursor === 'abc' ? nextList : list });
      }
      if (tool === 'slack_read_channel') return text({ messages: channel, pagination_info: 'x' });
      throw new Error(`unexpected tool ${tool}`);
    };
    const changes = await new SlackCollector(config, new RawStore(dir), {
      callTool,
      now: () => new Date('2026-12-03T13:00:00Z'),
      sleep: async () => {},
    }).run();
    expect(changes.warnings).toEqual([]);
    expect(listCursors).toEqual([undefined, 'abc']);
    expect(
      fs.readFileSync(path.join(dir, 'slack/test-kanal/2026-12-03.md'), 'utf8').split('---\n')[2],
    ).toBe(
      [
        '[10:00 1796281200.000100] Ali: :warning: #duyuru kanalına bakın',
        '  reactions: white_check_mark 2, eyes 1',
        '[10:05 1796281500.000200] Can: :eyes:',
        '',
      ].join('\n'),
    );
    expect(
      JSON.parse(fs.readFileSync(path.join(dir, '_index/slack-channels.json'), 'utf8')).channels,
    ).toEqual({
      C2: { name: 'duyuru', type: 'Private Channel', archived: true, collected: false },
      C1: {
        name: 'test-kanal',
        type: 'Public Channel',
        archived: false,
        collected: true,
        folder: 'slack/test-kanal',
      },
    });
  });

  it('collects every direct message and group DM when directMessages is on', async () => {
    const config = parseWikiRawConfig({
      outputDir: dir,
      slack: { channels: [], directMessages: true, requestDelayMs: 0 },
    }).slack!;
    const list = [
      '## My Channels',
      '',
      '### #genel',
      '- **ID:** C9',
      '- **Type:** Public Channel',
      '- **Archived:** No',
      '',
      '### DM with Ali Veli',
      '- **ID:** D1',
      '- **Type:** Direct Message',
      '- **User ID:** U1',
      '- **Archived:** No',
      '',
      '### DM with Jira',
      '- **ID:** D2',
      '- **Type:** Direct Message',
      '- **User ID:** U2',
      '- **Archived:** No',
    ].join('\n');
    const read: unknown[] = [];
    const callTool = async (tool: string, args: Record<string, unknown>) => {
      if (tool === 'slack_list_user_channels') return text({ result: list });
      if (tool === 'slack_read_user_profile') {
        return text({
          result: `User ID: ${args.user_id}\nBot: ${args.user_id === 'U2' ? 'Yes' : 'No'}\n`,
        });
      }
      if (tool === 'slack_read_channel') {
        read.push(args.channel_id);
        return text({
          messages: [
            'Channel: DM (D1)',
            '',
            '=== Message from Ali Veli <a@example.com> (U1) at 2026-12-03 10:00:00 +03 === ',
            'Message TS: 1796281200.000100',
            '> prod deploy yarın',
          ].join('\n'),
          pagination_info: 'x',
        });
      }
      throw new Error(`unexpected tool ${tool}`);
    };
    const changes = await new SlackCollector(config, new RawStore(dir), {
      callTool,
      now: () => new Date('2026-12-03T13:00:00Z'),
      sleep: async () => {},
    }).run();
    expect(changes.warnings).toEqual([]);
    expect(read).toEqual(['D1']);
    expect(changes.added).toEqual(['slack/dm-Ali-Veli/2026-12-03.md']);
    const channels = JSON.parse(
      fs.readFileSync(path.join(dir, '_index/slack-channels.json'), 'utf8'),
    ).channels;
    expect(channels.D1).toMatchObject({ collected: true, folder: 'slack/dm-Ali-Veli' });
    expect(channels.D2).toMatchObject({ user_id: 'U2', bot: true, collected: false });
    expect(channels.C9.collected).toBe(false);
  });
});
