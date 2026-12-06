import { logger } from '../../utils/logger.js';
import { WikiRawConfig, loadWikiRawConfig } from './config.js';
import { ConfluenceCollector } from './confluenceCollector.js';
import { DbCollector } from './dbCollector.js';
import { JiraCollector } from './jiraCollector.js';
import { SlackCollector, ToolCaller } from './slackCollector.js';
import { RawStore, RunChanges } from './store.js';

export type ServerToolCaller = (
  serverName: string,
  toolName: string,
  args: Record<string, unknown>,
) => Promise<any>;

export type WikiRawSource = 'slack' | 'jira' | 'confluence' | 'db';

const FIRST_RUN_DELAY_MS = 30_000;

const timers = new Map<WikiRawSource, NodeJS.Timeout>();
let stopped = true;
let queue: Promise<void> = Promise.resolve();

const report = (source: WikiRawSource, changes: RunChanges): void => {
  logger.log(
    `[wiki-raw] ${source} sync done: added ${changes.added.length}, updated ${changes.updated.length}, deleted ${changes.deleted.length}, warnings ${changes.warnings.length}`,
  );
  for (const warning of changes.warnings) logger.warn(`[wiki-raw] ${warning}`);
};

export const runWikiRawSource = async (
  source: WikiRawSource,
  config: WikiRawConfig,
  callServerTool: ServerToolCaller,
): Promise<void> => {
  const store = new RawStore(config.outputDir);
  if (source === 'slack' && config.slack) {
    const slack = config.slack;
    const callTool: ToolCaller = (tool, args) => callServerTool(slack.server, tool, args);
    report('slack', await new SlackCollector(slack, store, { callTool }).run());
  }
  if (source === 'jira' && config.jira) {
    const jira = config.jira;
    const callTool: ToolCaller = (tool, args) => callServerTool(jira.server, tool, args);
    report('jira', await new JiraCollector(jira, store, { callTool }).run());
  }
  if (source === 'confluence' && config.confluence) {
    const confluence = config.confluence;
    const callTool: ToolCaller = (tool, args) => callServerTool(confluence.server, tool, args);
    report('confluence', await new ConfluenceCollector(confluence, store, { callTool }).run());
  }
  if (source === 'db' && config.db) {
    const db = config.db;
    const callTool: ToolCaller = (tool, args) => callServerTool(db.server, tool, args);
    report('db', await new DbCollector(db, store, { callTool }).run());
  }
};

export const runWikiRawSync = async (
  config: WikiRawConfig,
  callServerTool: ServerToolCaller,
): Promise<void> => {
  await runWikiRawSource('slack', config, callServerTool);
  await runWikiRawSource('jira', config, callServerTool);
  await runWikiRawSource('confluence', config, callServerTool);
  await runWikiRawSource('db', config, callServerTool);
};

const enqueue = (task: () => Promise<void>): Promise<void> => {
  const next = queue.then(task, task);
  queue = next.catch(() => undefined);
  return next;
};

export const startWikiRawScheduler = (callServerTool: ServerToolCaller): boolean => {
  let config: WikiRawConfig | null;
  try {
    config = loadWikiRawConfig();
  } catch (error) {
    logger.error(
      `[wiki-raw] config could not be loaded, collector disabled: ${error instanceof Error ? error.message : String(error)}`,
    );
    return false;
  }
  if (!config) return false;
  const activeConfig = config;
  const sources: Array<{ source: WikiRawSource; intervalMinutes: number }> = [];
  if (activeConfig.slack) {
    sources.push({ source: 'slack', intervalMinutes: activeConfig.slack.intervalMinutes });
  }
  if (activeConfig.jira) {
    sources.push({ source: 'jira', intervalMinutes: activeConfig.jira.intervalMinutes });
  }
  if (activeConfig.confluence) {
    sources.push({
      source: 'confluence',
      intervalMinutes: activeConfig.confluence.intervalMinutes,
    });
  }
  if (activeConfig.db) {
    sources.push({ source: 'db', intervalMinutes: activeConfig.db.intervalMinutes });
  }
  if (sources.length === 0) return false;
  stopped = false;

  for (const { source, intervalMinutes } of sources) {
    const intervalMs = intervalMinutes * 60 * 1000;
    const tick = async () => {
      if (stopped) return;
      await enqueue(() => runWikiRawSource(source, activeConfig, callServerTool)).catch((error) => {
        logger.error(
          `[wiki-raw] ${source} sync failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
      if (!stopped) timers.set(source, setTimeout(tick, intervalMs));
    };
    timers.set(source, setTimeout(tick, FIRST_RUN_DELAY_MS));
    logger.log(
      `[wiki-raw] ${source} collector scheduled every ${intervalMinutes} min, output ${activeConfig.outputDir}`,
    );
  }
  return true;
};

export const stopWikiRawScheduler = (): void => {
  stopped = true;
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
};
