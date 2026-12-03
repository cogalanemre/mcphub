import { parseWikiRawConfig } from '../config.js';

describe('parseWikiRawConfig', () => {
  it('applies defaults', () => {
    const config = parseWikiRawConfig({ outputDir: '/raw', slack: { channels: ['C1'] } });
    expect(config.outputDir).toBe('/raw');
    expect(config.slack).toMatchObject({
      server: 'Slack',
      backfillDays: 90,
      lookbackDays: 7,
      intervalMinutes: 30,
      timezone: 'Europe/Istanbul',
      files: { enabled: true, maxBytes: 10 * 1024 * 1024 },
      reactions: { userEmojis: [], userMaxCount: 5 },
    });
    expect(config.slack!.infoEmojis).toBeUndefined();
  });

  it('normalizes emoji names and validates fields', () => {
    const config = parseWikiRawConfig({
      outputDir: '/raw',
      slack: {
        channels: ['C1'],
        infoEmojis: [':eyes:', 'x'],
        reactions: { userEmojis: [':x:', 'white_check_mark'] },
      },
    });
    expect(config.slack!.reactions.userEmojis).toEqual(['x', 'white_check_mark']);
    expect(config.slack!.infoEmojis).toEqual(['eyes', 'x']);
    expect(() =>
      parseWikiRawConfig({ outputDir: '/raw', slack: { channels: ['C1'], infoEmojis: 'eyes' } }),
    ).toThrow(/infoEmojis/);
    expect(() =>
      parseWikiRawConfig({ outputDir: 'relative', slack: { channels: ['C1'] } }),
    ).toThrow(/absolute/);
    expect(() => parseWikiRawConfig({ outputDir: '/raw', slack: { channels: [] } })).toThrow(
      /at least one/,
    );
    expect(() =>
      parseWikiRawConfig({ outputDir: '/raw', slack: { channels: ['C1'], timezone: 'Mars/Base' } }),
    ).toThrow(/timezone/);
    expect(() =>
      parseWikiRawConfig({ outputDir: '/raw', slack: { channels: ['C1'], lookbackDays: 0 } }),
    ).toThrow(/lookbackDays/);
  });
});
