import fs from 'fs';
import path from 'path';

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
  reactions: WikiRawSlackReactionsConfig;
}

export interface WikiRawJiraConfig {
  server: string;
  cloudId: string;
  siteUrl: string;
  projects: string[];
  since: string;
  lookbackDays: number;
  intervalMinutes: number;
  fullCheckHours: number;
  requestDelayMs: number;
  timezone: string;
  linkOnlyProjects: string[];
  skipCustomFields: string[];
  templateMinIssues: number;
  skipCommentPatterns: string[];
  skipCommentAuthors: string[];
  gitlabUrl?: string;
}

export interface WikiRawConfluenceConfig {
  server: string;
  cloudId: string;
  siteUrl: string;
  spaces: string[];
  since: string;
  lookbackDays: number;
  intervalMinutes: number;
  fullCheckHours: number;
  requestDelayMs: number;
  timezone: string;
  templateMinPages: number;
  skipLabels: string[];
  skipCommentAuthors: string[];
  infoEmojis: string[];
  gitlabUrl?: string;
  scopes: Record<string, WikiRawConfluenceScope>;
  excludePages: string[];
  excludeTitlePatterns: string[];
  redactSecrets: boolean;
}

export interface WikiRawConfluenceScope {
  include: string[];
  exclude: string[];
}

export interface WikiRawDbLabel {
  env?: string;
  note?: string;
}

export interface WikiRawDbConfig {
  server: string;
  projectPath: string;
  intervalMinutes: number;
  requestDelayMs: number;
  connections: string[];
  excludeConnections: string[];
  excludeDatabases: string[];
  excludeObjects: string[];
  labels: Record<string, WikiRawDbLabel>;
  pageSize: number;
  mongoMaxFields: number;
  redisMaxKeys: number;
  redisScanCount: number;
  redisMaxPatterns: number;
  redisMaxDistinct: number;
}

export interface WikiRawConfig {
  wikiRoot: string;
  outputDir: string;
  slack?: WikiRawSlackConfig;
  jira?: WikiRawJiraConfig;
  confluence?: WikiRawConfluenceConfig;
  db?: WikiRawDbConfig;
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

const DEFAULT_JIRA: Omit<WikiRawJiraConfig, 'cloudId' | 'siteUrl' | 'projects' | 'since'> = {
  server: 'Atlassian',
  lookbackDays: 3,
  intervalMinutes: 60,
  fullCheckHours: 24,
  requestDelayMs: 500,
  timezone: 'Europe/Istanbul',
  linkOnlyProjects: [],
  skipCustomFields: [
    'Rank',
    'Sprint',
    'Story Points',
    'Story point estimate',
    'development',
    'Epic Link',
    'Epik Bağlantısı',
    '[CHART] Date of First Response',
    '[CHART] Time in Status',
    'Ek Dosya veya Resimler',
  ],
  templateMinIssues: 3,
  skipCommentPatterns: ['^AI Reviewer bekleniyor\\.?$', '^AI Review inceleme başlatıldı\\.?$'],
  skipCommentAuthors: [],
};

const PROJECT_KEY = /^[A-Z][A-Z0-9_]*$/;

const projectKeys = (value: unknown, field: string, fallback: string[]): string[] => {
  const keys = stringList(value, field, fallback).map((key) => key.toUpperCase());
  const invalid = keys.find((key) => !PROJECT_KEY.test(key));
  if (invalid)
    throw new Error(`wiki raw config: "${field}" has an invalid project key "${invalid}"`);
  return keys;
};

const optionalUrl = (value: unknown, field: string): string | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^https?:\/\/\S+$/.test(value.trim())) {
    throw new Error(`wiki raw config: "${field}" must be an http(s) URL`);
  }
  return value.trim().replace(/\/+$/, '');
};

const parseJiraConfig = (raw: any): WikiRawJiraConfig => {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('wiki raw config: "jira" must be an object');
  }
  const siteUrl = optionalUrl(raw.siteUrl, 'jira.siteUrl');
  if (!siteUrl) throw new Error('wiki raw config: "jira.siteUrl" is required');
  const projects = projectKeys(raw.projects, 'jira.projects', []);
  if (projects.length === 0) {
    throw new Error('wiki raw config: "jira.projects" must list at least one project key');
  }
  if (typeof raw.since !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.since)) {
    throw new Error('wiki raw config: "jira.since" must be a date like 2026-01-01');
  }
  const timezone = raw.timezone ?? DEFAULT_JIRA.timezone;
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: timezone });
  } catch {
    throw new Error(`wiki raw config: unknown timezone "${timezone}"`);
  }
  const skipCommentPatterns = stringList(
    raw.skipCommentPatterns,
    'jira.skipCommentPatterns',
    DEFAULT_JIRA.skipCommentPatterns,
  );
  for (const pattern of skipCommentPatterns) {
    try {
      new RegExp(pattern, 'i');
    } catch {
      throw new Error(
        `wiki raw config: "jira.skipCommentPatterns" has an invalid pattern "${pattern}"`,
      );
    }
  }
  return {
    server:
      typeof raw.server === 'string' && raw.server.trim() ? raw.server.trim() : DEFAULT_JIRA.server,
    cloudId:
      typeof raw.cloudId === 'string' && raw.cloudId.trim()
        ? raw.cloudId.trim()
        : new URL(siteUrl).hostname,
    siteUrl,
    projects,
    since: raw.since,
    lookbackDays: positiveNumber(raw.lookbackDays, 'jira.lookbackDays', DEFAULT_JIRA.lookbackDays),
    intervalMinutes: positiveNumber(
      raw.intervalMinutes,
      'jira.intervalMinutes',
      DEFAULT_JIRA.intervalMinutes,
    ),
    fullCheckHours: positiveNumber(
      raw.fullCheckHours,
      'jira.fullCheckHours',
      DEFAULT_JIRA.fullCheckHours,
    ),
    requestDelayMs: nonNegativeNumber(
      raw.requestDelayMs,
      'jira.requestDelayMs',
      DEFAULT_JIRA.requestDelayMs,
    ),
    timezone,
    linkOnlyProjects: projectKeys(
      raw.linkOnlyProjects,
      'jira.linkOnlyProjects',
      DEFAULT_JIRA.linkOnlyProjects,
    ),
    skipCustomFields: stringList(
      raw.skipCustomFields,
      'jira.skipCustomFields',
      DEFAULT_JIRA.skipCustomFields,
    ),
    templateMinIssues: positiveNumber(
      raw.templateMinIssues,
      'jira.templateMinIssues',
      DEFAULT_JIRA.templateMinIssues,
    ),
    skipCommentPatterns,
    skipCommentAuthors: stringList(
      raw.skipCommentAuthors,
      'jira.skipCommentAuthors',
      DEFAULT_JIRA.skipCommentAuthors,
    ),
    gitlabUrl: optionalUrl(raw.gitlabUrl, 'jira.gitlabUrl'),
  };
};

const DEFAULT_CONFLUENCE: Omit<
  WikiRawConfluenceConfig,
  'cloudId' | 'siteUrl' | 'spaces' | 'since' | 'gitlabUrl' | 'scopes'
> = {
  server: 'Atlassian',
  lookbackDays: 3,
  intervalMinutes: 60,
  fullCheckHours: 24,
  requestDelayMs: 500,
  timezone: 'Europe/Istanbul',
  templateMinPages: 3,
  skipLabels: [],
  skipCommentAuthors: [],
  infoEmojis: ['warning', 'white_check_mark', 'heavy_check_mark', 'x', 'no_entry_sign'],
  excludePages: [],
  excludeTitlePatterns: [],
  redactSecrets: true,
};

const SPACE_KEY = /^~?[A-Za-z0-9_-]+$/;
const CONTENT_ID = /^\d+$/;

const contentIdList = (value: unknown, field: string): string[] => {
  const ids = stringList(value, field, []);
  const invalid = ids.find((id) => !CONTENT_ID.test(id));
  if (invalid) throw new Error(`wiki raw config: "${field}" has an invalid content id "${invalid}"`);
  return Array.from(new Set(ids));
};

const parseConfluenceScopes = (
  raw: unknown,
  spaces: string[],
): Record<string, WikiRawConfluenceScope> => {
  if (raw === undefined) return {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('wiki raw config: "confluence.scopes" must be an object keyed by space key');
  }
  const scopes: Record<string, WikiRawConfluenceScope> = {};
  for (const [key, value] of Object.entries(raw as Record<string, any>)) {
    if (!spaces.includes(key)) {
      throw new Error(`wiki raw config: "confluence.scopes.${key}" is not listed in "confluence.spaces"`);
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new Error(`wiki raw config: "confluence.scopes.${key}" must be an object`);
    }
    scopes[key] = {
      include: contentIdList(value.include, `confluence.scopes.${key}.include`),
      exclude: contentIdList(value.exclude, `confluence.scopes.${key}.exclude`),
    };
  }
  return scopes;
};

const parseConfluenceConfig = (raw: any): WikiRawConfluenceConfig => {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('wiki raw config: "confluence" must be an object');
  }
  const siteUrl = optionalUrl(raw.siteUrl, 'confluence.siteUrl');
  if (!siteUrl) throw new Error('wiki raw config: "confluence.siteUrl" is required');
  const spaces = stringList(raw.spaces, 'confluence.spaces', []);
  if (spaces.length === 0) {
    throw new Error('wiki raw config: "confluence.spaces" must list at least one space key');
  }
  const invalid = spaces.find((key) => !SPACE_KEY.test(key));
  if (invalid) {
    throw new Error(`wiki raw config: "confluence.spaces" has an invalid space key "${invalid}"`);
  }
  if (typeof raw.since !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.since)) {
    throw new Error('wiki raw config: "confluence.since" must be a date like 2026-01-01');
  }
  if (raw.redactSecrets !== undefined && typeof raw.redactSecrets !== 'boolean') {
    throw new Error('wiki raw config: "confluence.redactSecrets" must be a boolean');
  }
  const timezone = raw.timezone ?? DEFAULT_CONFLUENCE.timezone;
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: timezone });
  } catch {
    throw new Error(`wiki raw config: unknown timezone "${timezone}"`);
  }
  return {
    server:
      typeof raw.server === 'string' && raw.server.trim()
        ? raw.server.trim()
        : DEFAULT_CONFLUENCE.server,
    cloudId:
      typeof raw.cloudId === 'string' && raw.cloudId.trim()
        ? raw.cloudId.trim()
        : new URL(siteUrl).hostname,
    siteUrl,
    spaces: Array.from(new Set(spaces)),
    since: raw.since,
    lookbackDays: positiveNumber(
      raw.lookbackDays,
      'confluence.lookbackDays',
      DEFAULT_CONFLUENCE.lookbackDays,
    ),
    intervalMinutes: positiveNumber(
      raw.intervalMinutes,
      'confluence.intervalMinutes',
      DEFAULT_CONFLUENCE.intervalMinutes,
    ),
    fullCheckHours: positiveNumber(
      raw.fullCheckHours,
      'confluence.fullCheckHours',
      DEFAULT_CONFLUENCE.fullCheckHours,
    ),
    requestDelayMs: nonNegativeNumber(
      raw.requestDelayMs,
      'confluence.requestDelayMs',
      DEFAULT_CONFLUENCE.requestDelayMs,
    ),
    timezone,
    templateMinPages: positiveNumber(
      raw.templateMinPages,
      'confluence.templateMinPages',
      DEFAULT_CONFLUENCE.templateMinPages,
    ),
    skipLabels: stringList(raw.skipLabels, 'confluence.skipLabels', DEFAULT_CONFLUENCE.skipLabels),
    skipCommentAuthors: stringList(
      raw.skipCommentAuthors,
      'confluence.skipCommentAuthors',
      DEFAULT_CONFLUENCE.skipCommentAuthors,
    ),
    infoEmojis: stringList(
      raw.infoEmojis,
      'confluence.infoEmojis',
      DEFAULT_CONFLUENCE.infoEmojis,
    ).map((name) => name.replace(/^:|:$/g, '')),
    gitlabUrl: optionalUrl(raw.gitlabUrl, 'confluence.gitlabUrl'),
    scopes: parseConfluenceScopes(raw.scopes, spaces),
    excludePages: contentIdList(raw.excludePages, 'confluence.excludePages'),
    excludeTitlePatterns: stringList(
      raw.excludeTitlePatterns,
      'confluence.excludeTitlePatterns',
      DEFAULT_CONFLUENCE.excludeTitlePatterns,
    ).map((pattern) => {
      try {
        new RegExp(pattern, 'iu');
      } catch {
        throw new Error(`wiki raw config: invalid "confluence.excludeTitlePatterns" entry "${pattern}"`);
      }
      return pattern;
    }),
    redactSecrets: raw.redactSecrets ?? DEFAULT_CONFLUENCE.redactSecrets,
  };
};

const DEFAULT_DB: Omit<WikiRawDbConfig, 'projectPath'> = {
  server: 'DataGrip',
  intervalMinutes: 1440,
  requestDelayMs: 200,
  connections: [],
  excludeConnections: [],
  excludeDatabases: [],
  excludeObjects: [],
  labels: {},
  pageSize: 10,
  mongoMaxFields: 300,
  redisMaxKeys: 5000,
  redisScanCount: 1000,
  redisMaxPatterns: 200,
  redisMaxDistinct: 20,
};

const regexList = (value: unknown, field: string): string[] =>
  stringList(value, field, []).map((pattern) => {
    try {
      new RegExp(pattern, 'i');
    } catch {
      throw new Error(`wiki raw config: "${field}" has an invalid pattern "${pattern}"`);
    }
    return pattern;
  });

const parseDbLabels = (raw: unknown): Record<string, WikiRawDbLabel> => {
  if (raw === undefined) return {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('wiki raw config: "db.labels" must be an object keyed by connection id');
  }
  const labels: Record<string, WikiRawDbLabel> = {};
  for (const [id, value] of Object.entries(raw as Record<string, any>)) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new Error(`wiki raw config: "db.labels.${id}" must be an object`);
    }
    const label: WikiRawDbLabel = {};
    for (const key of ['env', 'note'] as const) {
      if (value[key] === undefined) continue;
      if (typeof value[key] !== 'string' || !value[key].trim()) {
        throw new Error(`wiki raw config: "db.labels.${id}.${key}" must be a non-empty string`);
      }
      label[key] = value[key].trim();
    }
    labels[id] = label;
  }
  return labels;
};

const parseDbConfig = (raw: any): WikiRawDbConfig => {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('wiki raw config: "db" must be an object');
  }
  if (typeof raw.projectPath !== 'string' || !raw.projectPath.trim()) {
    throw new Error('wiki raw config: "db.projectPath" is required');
  }
  const number = (key: keyof typeof DEFAULT_DB) =>
    positiveNumber(raw[key], `db.${key}`, DEFAULT_DB[key] as number);
  return {
    server:
      typeof raw.server === 'string' && raw.server.trim() ? raw.server.trim() : DEFAULT_DB.server,
    projectPath: raw.projectPath.trim(),
    intervalMinutes: number('intervalMinutes'),
    requestDelayMs: nonNegativeNumber(
      raw.requestDelayMs,
      'db.requestDelayMs',
      DEFAULT_DB.requestDelayMs,
    ),
    connections: stringList(raw.connections, 'db.connections', []),
    excludeConnections: stringList(raw.excludeConnections, 'db.excludeConnections', []),
    excludeDatabases: regexList(raw.excludeDatabases, 'db.excludeDatabases'),
    excludeObjects: regexList(raw.excludeObjects, 'db.excludeObjects'),
    labels: parseDbLabels(raw.labels),
    pageSize: Math.min(number('pageSize'), 10),
    mongoMaxFields: number('mongoMaxFields'),
    redisMaxKeys: number('redisMaxKeys'),
    redisScanCount: number('redisScanCount'),
    redisMaxPatterns: number('redisMaxPatterns'),
    redisMaxDistinct: number('redisMaxDistinct'),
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
    jira: value.jira === undefined ? undefined : parseJiraConfig(value.jira),
    confluence:
      value.confluence === undefined ? undefined : parseConfluenceConfig(value.confluence),
    db: value.db === undefined ? undefined : parseDbConfig(value.db),
  };
};

export const loadWikiRawConfig = (env: NodeJS.ProcessEnv = process.env): WikiRawConfig | null => {
  const configPath = env[WIKI_RAW_CONFIG_ENV];
  if (!configPath) return null;
  const text = fs.readFileSync(configPath, 'utf8');
  return parseWikiRawConfig(JSON.parse(text));
};
