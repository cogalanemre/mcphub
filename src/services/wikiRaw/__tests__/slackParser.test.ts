import {
  extractSlackReferences,
  parseChannelList,
  parseChannelPage,
  parseReactionUsers,
  parseSlackTimeText,
  parseThreadPage,
  parseToolPayload,
} from '../slackParser.js';

const toolResult = (payload: unknown) => ({
  content: [{ type: 'text', text: JSON.stringify(payload) }],
});

const CHANNEL_TEXT = [
  'Channel: #discovery-journey-karargah (C0B31H9HRU1)',
  '',
  '=== Message from Coşkun Ateş <coskun.ates@example.com> (U08D88HEDRV) at 2026-12-03 14:56:53 +03 === ',
  'Message TS: 1796299013.674779',
  '> 1 ay be göz açıp kapayanaca geçer :smile:',
  '> Thread: 26 replies (latest: 2026-12-03 15:13:52 +03)',
  '',
  '=== Message from Hasan Yılmaz <hasan@example.com> (U08D88HASQ7) at 2026-12-03 14:56:07 +03 === ',
  'Message TS: 1796298967.612089',
  '>',
  '> Reactions: rolling_on_the_floor_laughing (4), +1::skin-tone-6 (1)',
  '> Files: image.png (ID: F0CNZJMLU2Z, image/png, 240.4 KB), report.pdf (ID: F0CH8N080L8, application/pdf, 1.6 MB)',
  '',
  '=== Message from Yeni Talep (B0BEY6HAPD4) at 2026-12-03 13:57:27 +03 === ',
  'Message TS: 1796295447.864329',
  '> *Talep No:* EN-1',
  '>',
  '> *Tip:* `Talep`',
  '',
  '=== Message from broken header without ts',
].join('\n');

describe('slackParser', () => {
  it('parses channel history messages with metadata lines', () => {
    const page = parseChannelPage(
      parseToolPayload(
        toolResult({
          messages: CHANNEL_TEXT,
          pagination_info: 'There are more messages available. use cursor: `abc123=`',
        }),
      ),
    );

    expect(page.channelName).toBe('discovery-journey-karargah');
    expect(page.channelId).toBe('C0B31H9HRU1');
    expect(page.nextCursor).toBe('abc123=');
    expect(page.messages).toHaveLength(3);
    expect(page.unparsed).toHaveLength(1);

    const [thread, files, bot] = page.messages;
    expect(thread).toMatchObject({
      ts: '1796299013.674779',
      author: 'Coşkun Ateş',
      authorId: 'U08D88HEDRV',
      text: '1 ay be göz açıp kapayanaca geçer :smile:',
      replyCount: 26,
      latestReplyText: '2026-12-03 15:13:52 +03',
    });
    expect(files.text).toBe('');
    expect(files.reactions).toEqual([
      { name: 'rolling_on_the_floor_laughing', count: 4 },
      { name: '+1::skin-tone-6', count: 1 },
    ]);
    expect(files.files).toEqual([
      {
        id: 'F0CNZJMLU2Z',
        name: 'image.png',
        mimeType: 'image/png',
        sizeText: '240.4 KB',
        sizeBytes: Math.round(240.4 * 1024),
      },
      {
        id: 'F0CH8N080L8',
        name: 'report.pdf',
        mimeType: 'application/pdf',
        sizeText: '1.6 MB',
        sizeBytes: Math.round(1.6 * 1024 * 1024),
      },
    ]);
    expect(bot).toMatchObject({ author: 'Yeni Talep', authorId: 'B0BEY6HAPD4', replyCount: 0 });
    expect(bot.text).toBe('*Talep No:* EN-1\n\n*Tip:* `Talep`');
  });

  it('parses a thread with parent and replies', () => {
    const text = [
      '=== THREAD PARENT MESSAGE ===',
      'From: Yeni Talep (B0BEY6HAPD4)',
      'Time: 2026-12-03 14:38:50 +03',
      'Message TS: 1796297930.555629',
      '> *Yeni Talep*',
      '',
      '=== THREAD REPLIES (2 total) ===',
      '',
      '--- Reply 1 of 2 ---',
      'From: Hamza Aydın <hamza@example.com> (U08GZ0WG0R4)',
      'Time: 2026-12-03 14:39:25 +03',
      'Message TS: 1796297965.937009',
      '> konuya ait ekran görüntüsü eklenmiştir.',
      '> Files: image.png (ID: F0CP2QBGG8N, image/png, 188.9 KB)',
      '',
      '--- Reply 2 of 2 ---',
      'From: İbrahim Guruhan <ibrahim@example.com> (U09GBKRKVEX)',
      'Time: 2026-12-03 15:00:00 +03',
      'Message TS: 1796299200.000100',
      '> teşekkürler',
      '> Reactions: white_check_mark (1)',
    ].join('\n');
    const page = parseThreadPage(
      parseToolPayload(
        toolResult({
          messages: text,
          pagination_info: 'There are no more messages in this thread.',
        }),
      ),
    );
    expect(page.nextCursor).toBeUndefined();
    expect(page.parent).toMatchObject({ ts: '1796297930.555629', author: 'Yeni Talep' });
    expect(page.replies.map((reply) => reply.ts)).toEqual([
      '1796297965.937009',
      '1796299200.000100',
    ]);
    expect(page.replies[0].files[0].id).toBe('F0CP2QBGG8N');
    expect(page.replies[1].reactions).toEqual([{ name: 'white_check_mark', count: 1 }]);
  });

  it('parses reaction users', () => {
    const users = parseReactionUsers(
      parseToolPayload(
        toolResult({
          result:
            'Reactions on message:\n\n:white_check_mark: × 2 — Mehmet Berk Akın (U094FNHHV3J), Celil Çamur (U08NR85AH7W)\n:rocket: × 1 — Hasan Yılmaz (U08D88HASQ7)',
        }),
      ),
    );
    expect(users.get('white_check_mark')).toEqual(['Mehmet Berk Akın', 'Celil Çamur']);
    expect(users.get('rocket')).toEqual(['Hasan Yılmaz']);
  });

  it('parses Slack display times', () => {
    expect(parseSlackTimeText('2026-12-03 15:13:52 +03')?.toISOString()).toBe(
      '2026-12-03T12:13:52.000Z',
    );
    expect(parseSlackTimeText('garbage')).toBeNull();
  });

  it('reads metadata lines that appear before forwarded content', () => {
    const page = parseChannelPage(
      parseToolPayload(
        toolResult({
          messages: [
            'Channel: #k (C1)',
            '',
            '=== Message from Berk <b@example.com> (U1) at 2026-09-15 16:59:11 +03 === ',
            'Message TS: 1789000000.000100',
            '> bu talep icin fikri olan var mi?',
            '> Thread: 10 replies (latest: 2026-09-15 19:23:55 +03)',
            '> Forwarded message from Şükran: Merhabalar',
            '> Talep No: EN-1',
          ].join('\n'),
        }),
      ),
    );
    expect(page.messages[0]).toMatchObject({
      replyCount: 10,
      latestReplyText: '2026-09-15 19:23:55 +03',
      text: 'bu talep icin fikri olan var mi?\nForwarded message from Şükran: Merhabalar\nTalep No: EN-1',
    });
  });

  it('extracts Slack message references from permalinks', () => {
    expect(
      extractSlackReferences(
        'bak <https://pttemyazilim.slack.com/archives/C08C8QR401H/p1794917323616439|link> ve https://x.slack.com/archives/C2/p1794917323616439?thread_ts=1794917000.000100&cid=C2',
      ),
    ).toEqual(['slack:C08C8QR401H/1794917323.616439', 'slack:C2/1794917323.616439']);
  });

  it('parses channels, direct messages and group DMs from the channel list', () => {
    const result = parseChannelList({
      result: [
        '## My Channels (showing 3, more results available)',
        '',
        '### #genel',
        '- **ID:** C1',
        '- **Type:** Public Channel',
        '- **Archived:** Yes',
        '',
        '### DM with Özgür İnce',
        '- **ID:** D1',
        '- **Type:** Direct Message',
        '- **User ID:** U1',
        '- **Archived:** No',
        '',
        '### Group DM',
        '- **ID:** C2',
        '- **Type:** Group DM',
        '- **Members:** Group messaging with: @ali.veli, @can.kaya',
        '- **Archived:** No',
        '',
        '---',
        'Pagination: More results available. Use cursor: "abc="',
      ].join('\n'),
    });
    expect(result).toEqual({
      nextCursor: 'abc=',
      channels: [
        { id: 'C1', name: 'genel', type: 'Public Channel', archived: true },
        { id: 'D1', name: 'dm-Özgür İnce', type: 'Direct Message', archived: false, userId: 'U1' },
        { id: 'C2', name: 'mpdm-ali.veli--can.kaya', type: 'Group DM', archived: false },
      ],
    });
  });
});
