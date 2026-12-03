import { formatSlackText, isSystemMessage, splitForwards } from '../slackFormat.js';

describe('formatSlackText', () => {
  it('turns Slack markup into readable markdown', () => {
    expect(
      formatSlackText(
        '<@U1|Ali> <@U2> <#C1|genel> <mailto:a@b.com|a@b.com> <http://x.com|x.com> <https://y.com|docs> <https://z.com> <!here> <!subteam^S1|@ekip> <!subteam^S2>',
        { userName: (id) => (id === 'U2' ? 'Veli' : undefined) },
      ),
    ).toBe(
      '@Ali @Veli #genel a@b.com [x.com](http://x.com) [docs](https://y.com) https://z.com @here @ekip @subteam:S2',
    );
  });

  it('falls back to unknown-user, decodes entities, drops emoji and converts bold', () => {
    expect(formatSlackText('<@U7> *dikkat* a &lt;b&gt; &amp; c :alert: :+1::skin-tone-3:')).toBe(
      '@unknown-user **dikkat** a <b> & c',
    );
  });

  it('replaces Slack permalinks with message IDs', () => {
    expect(
      formatSlackText('bkz https://w.slack.com/archives/C1/p1789386164135189?thread_ts=1.2 lütfen'),
    ).toBe('bkz slack:C1/1789386164.135189 lütfen');
  });
});

describe('splitForwards', () => {
  it('separates own text from forwarded content', () => {
    expect(splitForwards('ilgili case\nForwarded message from Ayşe: satır 1\nsatır 2')).toEqual({
      own: 'ilgili case',
      forwards: [
        { author: 'Ayşe', sourceId: undefined, text: 'satır 1\nsatır 2', truncated: false },
      ],
    });
  });
});

describe('splitForwards without author', () => {
  it('keeps the source link and marks truncation', () => {
    expect(
      splitForwards(
        'Forwarded message (https://w.slack.com/archives/C8/p1793608067080269): disk dolu — use slack_read_thread or slack_read_channel to read it in context',
      ).forwards,
    ).toEqual([
      {
        author: 'unknown',
        sourceId: 'slack:C8/1793608067.080269',
        text: 'disk dolu',
        truncated: true,
      },
    ]);
  });
});

describe('isSystemMessage', () => {
  it('detects join and canvas notices only', () => {
    expect(isSystemMessage('Ali has joined the channel')).toBe(true);
    expect(isSystemMessage('Burak made updates to a canvas tab: F0C9')).toBe(true);
    expect(isSystemMessage('canvas güncellemesi yaptım')).toBe(false);
  });

  it('removes emoji glued to words or to each other and keeps clock times', () => {
    expect(
      formatSlackText('vardır:joy: yayında :rocket::rocket::warning: saat 12:43:05 ok', {
        keepEmojis: new Set(['warning']),
      }),
    ).toBe('vardır yayında :warning: saat 12:43:05 ok');
  });
});
