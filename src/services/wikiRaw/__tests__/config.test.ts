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

  it('parses the jira section with defaults', () => {
    const config = parseWikiRawConfig({
      outputDir: '/raw',
      jira: { siteUrl: 'https://acme.atlassian.net/', projects: ['dj'], since: '2026-01-01' },
    });
    expect(config.jira).toMatchObject({
      server: 'Atlassian',
      cloudId: 'acme.atlassian.net',
      siteUrl: 'https://acme.atlassian.net',
      projects: ['DJ'],
      lookbackDays: 3,
      linkOnlyProjects: [],
    });
  });

  it('rejects invalid jira settings', () => {
    const jira = { siteUrl: 'https://acme.atlassian.net', projects: ['DJ'], since: '2026-01-01' };
    expect(() =>
      parseWikiRawConfig({ outputDir: '/raw', jira: { ...jira, projects: [] } }),
    ).toThrow(/jira.projects/);
    expect(() =>
      parseWikiRawConfig({ outputDir: '/raw', jira: { ...jira, since: '01.01.2026' } }),
    ).toThrow(/jira.since/);
    expect(() =>
      parseWikiRawConfig({ outputDir: '/raw', jira: { ...jira, skipCommentPatterns: ['('] } }),
    ).toThrow(/skipCommentPatterns/);
    expect(() =>
      parseWikiRawConfig({ outputDir: '/raw', jira: { ...jira, linkOnlyProjects: ['dsd-1'] } }),
    ).toThrow(/project key/);
  });
  it('parses the confluence section with defaults', () => {
    const config = parseWikiRawConfig({
      outputDir: '/raw',
      confluence: {
        siteUrl: 'https://acme.atlassian.net/',
        spaces: ['IM', 'Loyalty', 'IM'],
        since: '2026-01-01',
        infoEmojis: [':warning:'],
      },
    });
    expect(config.confluence).toMatchObject({
      server: 'Atlassian',
      cloudId: 'acme.atlassian.net',
      spaces: ['IM', 'Loyalty'],
      lookbackDays: 3,
      templateMinPages: 3,
      infoEmojis: ['warning'],
    });
  });

  it('rejects invalid confluence settings', () => {
    const confluence = {
      siteUrl: 'https://acme.atlassian.net',
      spaces: ['IM'],
      since: '2026-01-01',
    };
    expect(() =>
      parseWikiRawConfig({ outputDir: '/raw', confluence: { ...confluence, spaces: [] } }),
    ).toThrow(/confluence.spaces/);
    expect(() =>
      parseWikiRawConfig({ outputDir: '/raw', confluence: { ...confluence, spaces: ['I M'] } }),
    ).toThrow(/space key/);
    expect(() =>
      parseWikiRawConfig({ outputDir: '/raw', confluence: { ...confluence, since: 'dün' } }),
    ).toThrow(/confluence.since/);
  });
});
