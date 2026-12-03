import { logger } from '../../utils/logger.js';
import { WikiRawConfig, loadWikiRawConfig } from './config.js';
import { SlackCollector, ToolCaller } from './slackCollector.js';
import { RawStore } from './store.js';

export type ServerToolCaller = (
  serverName: string,
  toolName: string,
  args: Record<string, unknown>,
) => Promise<any>;

const FIRST_RUN_DELAY_MS = 30_000;

let timer: NodeJS.Timeout | undefined;
let stopped = true;

export const runWikiRawSync = async (
  config: WikiRawConfig,
  callServerTool: ServerToolCaller,
): Promise<void> => {
  if (!config.slack) return;
  const slack = config.slack;
  const store = new RawStore(config.outputDir);
  const callTool: ToolCaller = (tool, args) => callServerTool(slack.server, tool, args);
  const changes = await new SlackCollector(slack, store, { callTool }).run();
  logger.log(
    `[wiki-raw] slack sync done: added ${changes.added.length}, updated ${changes.updated.length}, deleted ${changes.deleted.length}, warnings ${changes.warnings.length}`,
  );
  for (const warning of changes.warnings) logger.warn(`[wiki-raw] ${warning}`);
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
  if (!config?.slack) return false;
  const intervalMs = config.slack.intervalMinutes * 60 * 1000;
  const activeConfig = config;
  stopped = false;

  const tick = async () => {
    if (stopped) return;
    await runWikiRawSync(activeConfig, callServerTool).catch((error) => {
      logger.error(
        `[wiki-raw] sync failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
    if (!stopped) timer = setTimeout(tick, intervalMs);
  };

  timer = setTimeout(tick, FIRST_RUN_DELAY_MS);
  logger.log(
    `[wiki-raw] collector scheduled every ${activeConfig.slack!.intervalMinutes} min, output ${activeConfig.outputDir}`,
  );
  return true;
};

export const stopWikiRawScheduler = (): void => {
  stopped = true;
  if (timer) clearTimeout(timer);
  timer = undefined;
};
