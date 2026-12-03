import fs from 'fs';
import path from 'path';

export interface WikiRawSlackFilesConfig {
  enabled: boolean;
  maxBytes: number;
  mimeTypes: string[];
}

export interface WikiRawSlackReactionsConfig {
  userEmojis: string[];
  userMaxCount: number;
}

export interface WikiRawSlackConfig {
  server: string;
  channels: string[];
  backfillDays: number;
  lookbackDays: number;
  intervalMinutes: number;
  threadRecheckHours: number;
  requestDelayMs: number;
  timezone: string;
  workspaceUrl?: string;
  includeBotMessages: boolean;
  userGroups: Record<string, string>;
  infoEmojis?: string[];
  directMessages: boolean;
  files: WikiRawSlackFilesConfig;
  reactions: WikiRawSlackReactionsConfig;
}

export interface WikiRawConfig {
  wikiRoot: string;
  outputDir: string;
  slack?: WikiRawSlackConfig;
}

export const WIKI_RAW_CONFIG_ENV = 'WIKI_RAW_CONFIG';

const DEFAULT_SLACK: WikiRawSlackConfig = {
  server: 'Slack',
  channels: [],
  backfillDays: 90,
  lookbackDays: 7,
  intervalMinutes: 30,
  threadRecheckHours: 24,
  requestDelayMs: 1000,
  timezone: 'Europe/Istanbul',
  includeBotMessages: false,
  directMessages: false,
  userGroups: {},
  files: {
    enabled: true,
    maxBytes: 10 * 1024 * 1024,
    mimeTypes: ['image/', 'application/pdf', 'text/'],
  },
  reactions: {
    userEmojis: [],
    userMaxCount: 5,
  },
};

const positiveNumber = (value: unknown, field: string, fallback: number): number => {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`wiki raw config: "${field}" must be a positive number`);
  }
  return value;
};

const nonNegativeNumber = (value: unknown, field: string, fallback: number): number => {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`wiki raw config: "${field}" must be zero or a positive number`);
  }
  return value;
};

const stringList = (value: unknown, field: string, fallback: string[]): string[] => {
  if (value === undefined) return fallback;
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.trim())) {
    throw new Error(`wiki raw config: "${field}" must be a list of non-empty strings`);
  }
  return value.map((item) => item.trim());
};

const parseSlackConfig = (raw: any): WikiRawSlackConfig => {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('wiki raw config: "slack" must be an object');
  }
  if (raw.directMessages !== undefined && typeof raw.directMessages !== 'boolean') {
    throw new Error('wiki raw config: "slack.directMessages" must be true or false');
  }
  const channels = stringList(raw.channels, 'slack.channels', []);
  if (channels.length === 0 && raw.directMessages !== true) {
    throw new Error('wiki raw config: "slack.channels" must list at least one channel ID');
  }
  const timezone = raw.timezone ?? DEFAULT_SLACK.timezone;
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: timezone });
  } catch {
    throw new Error(`wiki raw config: unknown timezone "${timezone}"`);
  }
  const userGroups = raw.userGroups ?? {};
  if (
    typeof userGroups !== 'object' ||
    Array.isArray(userGroups) ||
    Object.values(userGroups).some((value) => typeof value !== 'string' || !value.trim())
  ) {
    throw new Error('wiki raw config: "slack.userGroups" must map group IDs to names');
  }
  if (raw.includeBotMessages !== undefined && typeof raw.includeBotMessages !== 'boolean') {
    throw new Error('wiki raw config: "slack.includeBotMessages" must be true or false');
  }
  const emojiName = (name: string) => name.replace(/^:|:$/g, '');
  const files = raw.files ?? {};
  const reactions = raw.reactions ?? {};
  return {
    server:
      typeof raw.server === 'string' && raw.server.trim()
        ? raw.server.trim()
        : DEFAULT_SLACK.server,
    channels,
    backfillDays: positiveNumber(
      raw.backfillDays,
      'slack.backfillDays',
      DEFAULT_SLACK.backfillDays,
    ),
    lookbackDays: positiveNumber(
      raw.lookbackDays,
      'slack.lookbackDays',
      DEFAULT_SLACK.lookbackDays,
    ),
    intervalMinutes: positiveNumber(
      raw.intervalMinutes,
      'slack.intervalMinutes',
      DEFAULT_SLACK.intervalMinutes,
    ),
    threadRecheckHours: positiveNumber(
      raw.threadRecheckHours,
      'slack.threadRecheckHours',
      DEFAULT_SLACK.threadRecheckHours,
    ),
    requestDelayMs: nonNegativeNumber(
      raw.requestDelayMs,
      'slack.requestDelayMs',
      DEFAULT_SLACK.requestDelayMs,
    ),
    timezone,
    workspaceUrl:
      typeof raw.workspaceUrl === 'string' && raw.workspaceUrl.trim()
        ? raw.workspaceUrl.trim().replace(/\/+$/, '')
        : undefined,
    includeBotMessages: raw.includeBotMessages === true,
    directMessages: raw.directMessages === true,
    userGroups: Object.fromEntries(
      Object.entries(userGroups as Record<string, string>).map(([id, name]) => [
        id,
        name.startsWith('@') ? name : `@${name}`,
      ]),
    ),
    infoEmojis:
      raw.infoEmojis === undefined
        ? undefined
        : stringList(raw.infoEmojis, 'slack.infoEmojis', []).map(emojiName),
    files: {
      enabled: files.enabled === undefined ? DEFAULT_SLACK.files.enabled : files.enabled === true,
      maxBytes: positiveNumber(
        files.maxBytes,
        'slack.files.maxBytes',
        DEFAULT_SLACK.files.maxBytes,
      ),
      mimeTypes: stringList(
        files.mimeTypes,
        'slack.files.mimeTypes',
        DEFAULT_SLACK.files.mimeTypes,
      ),
    },
    reactions: {
      userEmojis: stringList(
        reactions.userEmojis,
        'slack.reactions.userEmojis',
        DEFAULT_SLACK.reactions.userEmojis,
      ).map(emojiName),
      userMaxCount: positiveNumber(
        reactions.userMaxCount,
        'slack.reactions.userMaxCount',
        DEFAULT_SLACK.reactions.userMaxCount,
      ),
    },
  };
};

export const parseWikiRawConfig = (raw: unknown): WikiRawConfig => {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('wiki raw config must be a JSON object');
  }
  const value = raw as Record<string, unknown>;
  if (typeof value.outputDir !== 'string' || !value.outputDir.trim()) {
    throw new Error('wiki raw config: "outputDir" is required');
  }
  if (!path.isAbsolute(value.outputDir)) {
    throw new Error('wiki raw config: "outputDir" must be an absolute path');
  }
  if (
    value.wikiRoot !== undefined &&
    (typeof value.wikiRoot !== 'string' || !path.isAbsolute(value.wikiRoot))
  ) {
    throw new Error('wiki raw config: "wikiRoot" must be an absolute path');
  }
  const outputDir = path.resolve(value.outputDir);
  return {
    wikiRoot: value.wikiRoot ? path.resolve(value.wikiRoot as string) : path.dirname(outputDir),
    outputDir,
    slack: value.slack === undefined ? undefined : parseSlackConfig(value.slack),
  };
};

export const loadWikiRawConfig = (env: NodeJS.ProcessEnv = process.env): WikiRawConfig | null => {
  const configPath = env[WIKI_RAW_CONFIG_ENV];
  if (!configPath) return null;
  const text = fs.readFileSync(configPath, 'utf8');
  return parseWikiRawConfig(JSON.parse(text));
};
