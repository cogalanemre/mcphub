import path from 'path';
import { WikiRawSlackConfig } from './config.js';
import {
  findUnresolvedUserIds,
  extractReferenceIds,
  formatSlackText,
  isSystemMessage,
  splitForwards,
} from './slackFormat.js';
import {
  SlackFileRef,
  SlackMessage,
  getToolText,
  parseChannelList,
  parseChannelPage,
  parseReactionUsers,
  parseThreadPage,
  parseToolPayload,
  slackMessageId,
} from './slackParser.js';
import { RawStore, RunChanges, emptyChanges } from './store.js';

export type ToolCaller = (tool: string, args: Record<string, unknown>) => Promise<any>;

interface ThreadState {
  file: string;
  replyCount: number;
  latestReplyText?: string;
  checkedAt: string;
  empty?: boolean;
}

interface ReactionCacheEntry {
  signature: string;
  users: Record<string, string[]>;
}

interface ChannelState {
  name?: string;
  initialized: boolean;
  backfillFrom?: string;
  lastRunAt?: string;
  threads: Record<string, ThreadState>;
  days: Record<string, string>;
  reactions: Record<string, ReactionCacheEntry>;
}

interface SlackState {
  version: 1;
  channels: Record<string, ChannelState>;
  assets: Record<string, string>;
  users?: Record<string, string>;
}

interface MessageIndexEntry {
  file: string;
  channel_id: string;
  thread_id?: string;
  at: string;
  deleted?: boolean;
}

interface MessageIndex {
  version: 1;
  messages: Record<string, MessageIndexEntry>;
}

export const SLACK_MESSAGE_INDEX = '_index/slack-messages.json';
export const SLACK_CHANNEL_INDEX = '_index/slack-channels.json';

interface ChannelIndexEntry {
  name: string;
  type?: string;
  archived?: boolean;
  user_id?: string;
  bot?: boolean;
  collected: boolean;
  folder?: string;
}

interface ChannelIndex {
  version: 1;
  refreshed_at?: string;
  channels: Record<string, ChannelIndexEntry>;
}

const CHANNEL_INDEX_REFRESH_MS = 24 * 60 * 60 * 1000;
const CHANNEL_LIST_MAX_PAGES = 50;
const SLACK_SYSTEM_USERS = new Set(['USLACKBOT', 'USLACK']);
const DIRECT_MESSAGE_TYPES = new Set(['Direct Message', 'Group DM']);

export interface SlackCollectorDeps {
  callTool: ToolCaller;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RETRIES = 3;

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const MIME_EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'text/csv': 'csv',
  'text/markdown': 'md',
};

export const localDate = (date: Date, timeZone: string): string =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);

const zoneOffsetMs = (date: Date, timeZone: string): number => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  );
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
};

export const startOfLocalDay = (date: Date, timeZone: string): Date => {
  const [year, month, day] = localDate(date, timeZone).split('-').map(Number);
  const utcMidnight = Date.UTC(year, month - 1, day);
  const guess = new Date(utcMidnight - zoneOffsetMs(new Date(utcMidnight), timeZone));
  return new Date(utcMidnight - zoneOffsetMs(guess, timeZone));
};

const tsToDate = (ts: string): Date => new Date(Math.floor(parseFloat(ts) * 1000));

interface LocalTime {
  date: string;
  time: string;
  offset: string;
}

export const localTime = (date: Date, timeZone: string): LocalTime => {
  const minutes = Math.round(zoneOffsetMs(date, timeZone) / 60000);
  const abs = Math.abs(minutes);
  const hours = String(Math.floor(abs / 60)).padStart(2, '0');
  const rest = abs % 60;
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
  return {
    date: localDate(date, timeZone),
    time,
    offset: `${minutes < 0 ? '-' : '+'}${hours}${rest ? `:${String(rest).padStart(2, '0')}` : ''}`,
  };
};

const baseReactionName = (name: string): string => name.replace(/::skin-tone-\d+$/, '');

const slug = (value: string): string =>
  value
    .trim()
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'unknown';

const isRateLimited = (message: string): boolean => /rate.?limit|429|ratelimited/i.test(message);

const reactionSignature = (message: SlackMessage): string =>
  message.reactions.map((reaction) => `${reaction.name}:${reaction.count}`).join(',');

export class SlackCollector {
  private readonly config: WikiRawSlackConfig;
  private readonly store: RawStore;
  private readonly callTool: ToolCaller;
  private readonly now: () => Date;
  private readonly sleep: (ms: number) => Promise<void>;
  private state!: SlackState;
  private changes!: RunChanges;
  private runAt!: Date;
  private index!: MessageIndex;
  private indexByFile!: Map<string, Set<string>>;
  private channelIndex!: ChannelIndex;
  private readonly infoEmojis?: ReadonlySet<string>;

  constructor(config: WikiRawSlackConfig, store: RawStore, deps: SlackCollectorDeps) {
    this.config = config;
    this.store = store;
    this.callTool = deps.callTool;
    this.now = deps.now ?? (() => new Date());
    this.sleep = deps.sleep ?? defaultSleep;
    this.infoEmojis = config.infoEmojis ? new Set(config.infoEmojis) : undefined;
  }

  async run(): Promise<RunChanges> {
    this.runAt = this.now();
    this.changes = emptyChanges();
    this.state = this.store.readState<SlackState>('slack') ?? {
      version: 1,
      channels: {},
      assets: {},
    };
    this.index = this.store.readData<MessageIndex>(SLACK_MESSAGE_INDEX) ?? {
      version: 1,
      messages: {},
    };
    this.indexByFile = new Map();
    for (const [id, entry] of Object.entries(this.index.messages)) {
      if (!this.indexByFile.has(entry.file)) this.indexByFile.set(entry.file, new Set());
      this.indexByFile.get(entry.file)!.add(id);
    }
    this.channelIndex = this.store.readData<ChannelIndex>(SLACK_CHANNEL_INDEX) ?? {
      version: 1,
      channels: {},
    };
    await this.refreshChannelIndex();
    for (const channelId of this.channelsToSync()) {
      try {
        await this.syncChannel(channelId);
      } catch (error) {
        this.changes.warnings.push(
          `channel ${channelId} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      this.store.writeState('slack', this.state);
      this.store.writeData(SLACK_MESSAGE_INDEX, this.index);
      this.store.writeData(SLACK_CHANNEL_INDEX, this.channelIndex);
      this.store.saveManifest();
    }
    this.store.appendLog('slack', this.changes, this.runAt);
    return this.changes;
  }

  private async call(tool: string, args: Record<string, unknown>): Promise<any> {
    for (let attempt = 0; ; attempt++) {
      if (this.config.requestDelayMs > 0) await this.sleep(this.config.requestDelayMs);
      let message: string | undefined;
      try {
        const result = await this.callTool(tool, args);
        if (!result?.isError) return result;
        message = getToolText(result) || 'tool returned an error';
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      if (!isRateLimited(message) || attempt >= MAX_RETRIES) {
        throw new Error(`${tool}: ${message}`);
      }
      await this.sleep(Math.max(this.config.requestDelayMs, 1000) * 2 ** (attempt + 2));
    }
  }

  private channelsToSync(): string[] {
    const ids = new Set(this.config.channels);
    if (this.config.directMessages) {
      for (const [id, entry] of Object.entries(this.channelIndex.channels)) {
        if (this.isCollected(id, entry)) ids.add(id);
      }
    }
    return Array.from(ids);
  }

  private isCollected(channelId: string, entry: ChannelIndexEntry): boolean {
    return (
      this.config.channels.includes(channelId) ||
      (this.config.directMessages &&
        !!entry.type &&
        DIRECT_MESSAGE_TYPES.has(entry.type) &&
        !entry.bot)
    );
  }

  private channelFolder(channelId: string, channel: ChannelState): string {
    return `slack/${slug(channel.name ?? this.channelIndex.channels[channelId]?.name ?? channelId)}`;
  }

  private async refreshChannelIndex(): Promise<void> {
    const refreshedAt = this.channelIndex.refreshed_at;
    if (
      refreshedAt &&
      this.runAt.getTime() - new Date(refreshedAt).getTime() < CHANNEL_INDEX_REFRESH_MS
    ) {
      return;
    }
    const listed = new Map<string, ChannelIndexEntry>();
    let cursor: string | undefined;
    try {
      for (let page = 0; page < CHANNEL_LIST_MAX_PAGES; page++) {
        const args: Record<string, unknown> = {
          types: 'public_channel,private_channel,im,mpim',
          limit: 200,
        };
        if (cursor) args.cursor = cursor;
        const result = parseChannelList(
          parseToolPayload(await this.call('slack_list_user_channels', args)),
        );
        for (const info of result.channels) {
          listed.set(info.id, {
            name: info.name,
            type: info.type,
            archived: info.archived,
            ...(info.userId ? { user_id: info.userId } : {}),
            collected: false,
          });
        }
        cursor = result.nextCursor;
        if (!cursor) break;
      }
    } catch (error) {
      this.changes.warnings.push(
        `channel list failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }
    for (const [id, entry] of Object.entries(this.channelIndex.channels)) {
      if (!listed.has(id) && entry.folder) listed.set(id, entry);
    }
    for (const [id, entry] of listed) {
      const previous = this.channelIndex.channels[id];
      if (previous?.folder) entry.folder = previous.folder;
      if (entry.user_id) {
        const bot = SLACK_SYSTEM_USERS.has(entry.user_id)
          ? true
          : previous?.user_id === entry.user_id && previous.bot !== undefined
            ? previous.bot
            : await this.isBotUser(entry.user_id);
        if (bot !== undefined) entry.bot = bot;
      }
      entry.collected = this.isCollected(id, entry);
    }
    this.channelIndex.channels = Object.fromEntries(
      Array.from(listed).sort(([, a], [, b]) => a.name.localeCompare(b.name)),
    );
    this.channelIndex.refreshed_at = this.runAt.toISOString();
  }

  private async isBotUser(userId: string): Promise<boolean | undefined> {
    try {
      const payload = parseToolPayload(
        await this.call('slack_read_user_profile', { user_id: userId }),
      );
      const text =
        typeof payload.result === 'string'
          ? payload.result
          : typeof payload.text === 'string'
            ? payload.text
            : '';
      const flag = text.match(/^Bot:[ \t]*(Yes|No)\b/im)?.[1];
      return flag ? flag.toLowerCase() === 'yes' : undefined;
    } catch (error) {
      this.changes.warnings.push(
        `user ${userId} bot lookup failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return undefined;
    }
  }

  private recordChannel(channelId: string, name: string | undefined, folder: string): void {
    const previous = this.channelIndex.channels[channelId];
    this.channelIndex.channels[channelId] = {
      ...previous,
      name: name ?? previous?.name ?? channelId,
      collected: true,
      folder,
    };
  }

  private filterReactions(messages: SlackMessage[]): void {
    if (!this.infoEmojis) return;
    for (const message of messages) {
      message.reactions = message.reactions.filter((reaction) =>
        this.infoEmojis!.has(baseReactionName(reaction.name)),
      );
    }
  }

  private async syncChannel(channelId: string): Promise<void> {
    const channel: ChannelState = (this.state.channels[channelId] ??= {
      initialized: false,
      threads: {},
      days: {},
      reactions: {},
    });
    const days = channel.initialized ? this.config.lookbackDays : this.config.backfillDays;
    let windowStart = startOfLocalDay(
      new Date(this.runAt.getTime() - days * DAY_MS),
      this.config.timezone,
    );
    if (channel.backfillFrom && windowStart < new Date(channel.backfillFrom)) {
      windowStart = new Date(channel.backfillFrom);
    }
    const oldest = (windowStart.getTime() / 1000).toFixed(6);

    const messages: SlackMessage[] = [];
    let cursor: string | undefined;
    do {
      const args: Record<string, unknown> = {
        channel_id: channelId,
        oldest,
        limit: 100,
        response_format: 'detailed',
      };
      if (cursor) args.cursor = cursor;
      const page = parseChannelPage(parseToolPayload(await this.call('slack_read_channel', args)));
      if (page.channelName) channel.name = page.channelName;
      this.filterReactions(page.messages);
      messages.push(...page.messages);
      this.recordUnparsed(channelId, channel, page.unparsed);
      cursor = page.nextCursor;
    } while (cursor);

    const channelDir = this.channelFolder(channelId, channel);
    this.recordChannel(channelId, channel.name, channelDir);
    const seenThreads = new Set<string>();
    const threadReplies = new Set<string>();
    const dayCandidates: SlackMessage[] = [];

    for (const message of messages) {
      if (message.replyCount > 0) {
        seenThreads.add(message.ts);
        try {
          const replies = await this.syncThread(channelId, channel, channelDir, message);
          for (const ts of replies) threadReplies.add(ts);
        } catch (error) {
          this.changes.warnings.push(
            `thread ${channelId}/${message.ts} failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      } else {
        dayCandidates.push(message);
      }
    }

    const dayGroups = new Map<string, SlackMessage[]>();
    for (const message of dayCandidates) {
      const id = slackMessageId(channelId, message.ts);
      const indexed = this.index.messages[id];
      const inThread =
        threadReplies.has(message.ts) ||
        (indexed?.thread_id !== undefined && indexed.thread_id !== id && !indexed.deleted);
      if (inThread || !this.keep(message)) continue;
      const date = localDate(tsToDate(message.ts), this.config.timezone);
      if (!dayGroups.has(date)) dayGroups.set(date, []);
      dayGroups.get(date)!.push(message);
    }

    for (const [date, dayMessages] of dayGroups) {
      dayMessages.sort((a, b) => parseFloat(a.ts) - parseFloat(b.ts));
      await this.prepare(channelId, channel, dayMessages);
      const relPath = `${channelDir}/${date}.md`;
      this.recordWrite(
        relPath,
        this.store.writeDocument(
          {
            relPath,
            source: 'slack',
            frontmatter: {
              kind: 'day',
              channel_id: channelId,
              date,
              message_count: dayMessages.length,
            },
            body: this.renderMessages(channelId, date, dayMessages, relPath),
          },
          this.runAt,
        ),
      );
      this.indexMessages(relPath, channelId, dayMessages);
      channel.days[date] = relPath;
    }

    const windowStartTs = windowStart.getTime() / 1000;
    const windowStartDate = localDate(windowStart, this.config.timezone);
    for (const [threadTs, thread] of Object.entries(channel.threads)) {
      if (parseFloat(threadTs) < windowStartTs) {
        delete channel.threads[threadTs];
      } else if (!seenThreads.has(threadTs)) {
        if (!thread.empty) this.recordDelete(thread.file);
        delete channel.threads[threadTs];
      }
    }
    for (const [date, file] of Object.entries(channel.days)) {
      if (date < windowStartDate) {
        delete channel.days[date];
      } else if (!dayGroups.has(date)) {
        this.recordDelete(file);
        delete channel.days[date];
      }
    }
    for (const ts of Object.keys(channel.reactions)) {
      if (parseFloat(ts) < windowStartTs) delete channel.reactions[ts];
    }

    channel.backfillFrom ??= windowStart.toISOString();
    channel.initialized = true;
    channel.lastRunAt = this.runAt.toISOString();
  }

  private async syncThread(
    channelId: string,
    channel: ChannelState,
    channelDir: string,
    parent: SlackMessage,
  ): Promise<string[]> {
    const date = localDate(tsToDate(parent.ts), this.config.timezone);
    const relPath = `${channelDir}/${date}-${parent.ts}.md`;
    const previous = channel.threads[parent.ts];
    const recheckDue =
      !previous ||
      this.runAt.getTime() - new Date(previous.checkedAt).getTime() >=
        this.config.threadRecheckHours * 60 * 60 * 1000;
    const changed =
      !previous ||
      previous.replyCount !== parent.replyCount ||
      previous.latestReplyText !== parent.latestReplyText ||
      previous.file !== relPath ||
      (!previous.empty &&
        (!this.store.exists(relPath) || this.store.entry(relPath)?.deleted === true)) ||
      (channel.reactions[parent.ts]?.signature ?? '') !== reactionSignature(parent);
    if (!changed && !recheckDue) return [];

    const replies: SlackMessage[] = [];
    let threadParent: SlackMessage = parent;
    let cursor: string | undefined;
    do {
      const args: Record<string, unknown> = {
        channel_id: channelId,
        message_ts: parent.ts,
        limit: 1000,
        response_format: 'detailed',
      };
      if (cursor) args.cursor = cursor;
      const page = parseThreadPage(parseToolPayload(await this.call('slack_read_thread', args)));
      this.filterReactions(page.parent ? [page.parent, ...page.replies] : page.replies);
      if (page.parent && !cursor) {
        threadParent = {
          ...page.parent,
          replyCount: parent.replyCount,
          latestReplyText: parent.latestReplyText,
        };
      }
      replies.push(...page.replies);
      this.recordUnparsed(channelId, channel, page.unparsed);
      cursor = page.nextCursor;
    } while (cursor);

    const replyTs = replies.map((reply) => reply.ts);
    const kept = [threadParent, ...replies].filter((message) => this.keep(message));
    const state: ThreadState = {
      file: relPath,
      replyCount: parent.replyCount,
      latestReplyText: parent.latestReplyText,
      checkedAt: this.runAt.toISOString(),
    };
    if (kept.length === 0) {
      if (previous && !previous.empty) this.recordDelete(previous.file);
      channel.threads[parent.ts] = { ...state, empty: true };
      return replyTs;
    }
    await this.prepare(channelId, channel, kept);
    const first = localTime(tsToDate(kept[0].ts), this.config.timezone);
    const last = localTime(tsToDate(kept[kept.length - 1].ts), this.config.timezone);
    const threadId = slackMessageId(channelId, parent.ts);
    this.recordWrite(
      relPath,
      this.store.writeDocument(
        {
          relPath,
          source: 'slack',
          frontmatter: {
            kind: 'thread',
            thread_id: threadId,
            date,
            span: `${first.date} ${first.time} – ${last.date} ${last.time} ${last.offset}`,
            reply_count: kept.filter((message) => message.ts !== parent.ts).length,
          },
          body: this.renderMessages(channelId, date, kept, relPath),
        },
        this.runAt,
      ),
    );
    this.indexMessages(relPath, channelId, kept, threadId);
    channel.threads[parent.ts] = state;
    return replyTs;
  }

  private isBot(message: SlackMessage): boolean {
    return (
      message.authorId.startsWith('B') ||
      message.authorId === 'USLACKBOT' ||
      message.author === 'Slackbot'
    );
  }

  private keep(message: SlackMessage): boolean {
    if (!this.config.includeBotMessages && this.isBot(message)) return false;
    if (isSystemMessage(message.text)) return false;
    if (message.files.length > 0) return true;
    const parts = splitForwards(message.text);
    return parts.forwards.length > 0 || formatSlackText(parts.own, this.formatContext()) !== '';
  }

  private async prepare(
    channelId: string,
    channel: ChannelState,
    messages: SlackMessage[],
  ): Promise<void> {
    await this.resolveUsers(messages);
    for (const message of messages) await this.resolveReactionUsers(channelId, channel, message);
    await this.downloadFiles(messages);
  }

  private async resolveUsers(messages: SlackMessage[]): Promise<void> {
    const users = (this.state.users ??= {});
    const missing = new Set(
      messages.flatMap((message) => findUnresolvedUserIds(message.text)).filter((id) => !users[id]),
    );
    for (const userId of missing) {
      try {
        const payload = parseToolPayload(
          await this.call('slack_read_user_profile', { user_id: userId }),
        );
        const text =
          typeof payload.result === 'string'
            ? payload.result
            : typeof payload.text === 'string'
              ? payload.text
              : '';
        const name =
          text.match(/^Display Name:[ \t]*(\S.*)$/m)?.[1] ??
          text.match(/^Real Name:[ \t]*(\S.*)$/m)?.[1];
        if (name) users[userId] = name.trim();
      } catch (error) {
        this.changes.warnings.push(
          `user ${userId} lookup failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  private formatContext() {
    return {
      userName: (id: string) => this.state.users?.[id],
      userGroup: (id: string) => this.config.userGroups[id],
      channelName: (id: string) => this.channelIndex.channels[id]?.name,
      keepEmojis: this.infoEmojis,
    };
  }

  private async resolveReactionUsers(
    channelId: string,
    channel: ChannelState,
    message: SlackMessage,
  ): Promise<void> {
    const totals = new Map<string, number>();
    for (const reaction of message.reactions) {
      const name = baseReactionName(reaction.name);
      totals.set(name, (totals.get(name) ?? 0) + reaction.count);
    }
    const watched = message.reactions.filter((reaction) => {
      const name = baseReactionName(reaction.name);
      return (
        this.config.reactions.userEmojis.includes(name) &&
        (totals.get(name) ?? 0) <= this.config.reactions.userMaxCount
      );
    });
    const signature = reactionSignature(message);
    const cached = channel.reactions[message.ts];
    if (watched.length === 0) {
      if (message.reactions.length > 0) channel.reactions[message.ts] = { signature, users: {} };
      else delete channel.reactions[message.ts];
      return;
    }
    let users = cached?.signature === signature ? cached.users : undefined;
    if (!users) {
      try {
        const result = await this.call('slack_get_reactions', {
          channel_id: channelId,
          message_ts: message.ts,
        });
        users = Object.fromEntries(parseReactionUsers(parseToolPayload(result)));
      } catch (error) {
        this.changes.warnings.push(
          `reactions for ${channelId}/${message.ts} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        return;
      }
      channel.reactions[message.ts] = { signature, users };
    }
    for (const reaction of watched) {
      if (users[reaction.name]) reaction.users = users[reaction.name];
    }
  }

  private fileAllowed(file: SlackFileRef): boolean {
    if (!this.config.files.enabled) return false;
    if (file.sizeBytes !== null && file.sizeBytes > this.config.files.maxBytes) return false;
    return this.config.files.mimeTypes.some((prefix) => file.mimeType.startsWith(prefix));
  }

  private assetPath(file: SlackFileRef): string {
    const fromName = path.extname(file.name).replace('.', '').toLowerCase();
    const ext =
      MIME_EXTENSIONS[file.mimeType] ?? (/^[a-z0-9]{1,8}$/.test(fromName) ? fromName : 'bin');
    return `slack/_assets/${file.id}.${ext}`;
  }

  private async downloadFiles(messages: SlackMessage[]): Promise<void> {
    for (const file of messages.flatMap((message) => message.files)) {
      if (!this.fileAllowed(file)) continue;
      const known = this.state.assets[file.id];
      if (known && this.store.exists(known)) continue;
      try {
        const result = await this.call('slack_read_file', { file_id: file.id });
        const data = this.extractFileData(result);
        if (!data) {
          this.changes.warnings.push(`file ${file.id} (${file.name}) returned no content`);
          continue;
        }
        if (data.length > this.config.files.maxBytes) continue;
        const relPath = this.assetPath(file);
        this.store.writeAsset(relPath, data);
        this.state.assets[file.id] = relPath;
        this.changes.added.push(relPath);
      } catch (error) {
        this.changes.warnings.push(
          `file ${file.id} (${file.name}) failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  private extractFileData(result: any): Buffer | null {
    const content: any[] = Array.isArray(result?.content) ? result.content : [];
    for (const item of content) {
      if (item?.type === 'image' && typeof item.data === 'string') {
        return Buffer.from(item.data, 'base64');
      }
      if (item?.type === 'resource' && item.resource) {
        if (typeof item.resource.blob === 'string')
          return Buffer.from(item.resource.blob, 'base64');
        if (typeof item.resource.text === 'string') return Buffer.from(item.resource.text, 'utf8');
      }
    }
    for (const item of content) {
      if (item?.type !== 'text' || typeof item.text !== 'string') continue;
      const match = item.text.match(/<(file_content_[0-9a-f]+)>\n?([\s\S]*?)\n?<\/\1>/);
      if (match) return Buffer.from(match[2], 'utf8');
    }
    return null;
  }

  private nonEmptyLines(text: string): string[] {
    return text.split('\n').filter((line) => line.trim() !== '');
  }

  private renderMessage(
    channelId: string,
    fileDate: string,
    message: SlackMessage,
    relPath: string,
  ): string[] {
    const context = this.formatContext();
    const at = localTime(tsToDate(message.ts), this.config.timezone);
    const stamp = at.date === fileDate ? at.time : `${at.date} ${at.time}`;
    const parts = splitForwards(message.text);
    const own = this.nonEmptyLines(formatSlackText(parts.own, context));
    const lines = [
      `[${stamp} ${message.ts}] ${message.author}:${own.length > 0 ? ` ${own[0]}` : ''}`,
      ...own.slice(1).map((line) => `  ${line}`),
    ];
    for (const forward of parts.forwards) {
      const body = this.nonEmptyLines(formatSlackText(forward.text, context));
      if (forward.truncated) {
        if (body.length > 0) body[body.length - 1] += ' [kesildi]';
        else body.push('[kesildi]');
      }
      lines.push(`  > forwarded · ${forward.author}`, ...body.map((line) => `  > ${line}`));
    }
    if (message.files.length > 0) {
      const files = message.files.map((file) => {
        const asset = this.state.assets[file.id];
        if (!asset || !this.store.exists(asset)) return `${file.name} (indirilmedi)`;
        const link = path.posix.relative(path.posix.dirname(relPath), asset);
        return `${file.mimeType.startsWith('image/') ? '!' : ''}[${file.name}](${link})`;
      });
      lines.push(`  files: ${files.join(', ')}`);
    }
    if (message.reactions.length > 0) {
      const grouped = new Map<string, { count: number; users: string[] }>();
      for (const reaction of message.reactions) {
        const name = baseReactionName(reaction.name);
        const entry = grouped.get(name) ?? { count: 0, users: [] };
        entry.count += reaction.count;
        for (const user of reaction.users ?? []) {
          if (!entry.users.includes(user)) entry.users.push(user);
        }
        grouped.set(name, entry);
      }
      const reactions = Array.from(grouped, ([name, entry]) =>
        entry.users.length > 0
          ? `${name} ${entry.count} (${entry.users.join(', ')})`
          : `${name} ${entry.count}`,
      );
      lines.push(`  reactions: ${reactions.join(', ')}`);
    }
    const self = slackMessageId(channelId, message.ts);
    const refs = Array.from(
      new Set([
        ...extractReferenceIds(message.text),
        ...parts.forwards.flatMap((forward) => (forward.sourceId ? [forward.sourceId] : [])),
      ]),
    ).filter((id) => id !== self);
    if (refs.length > 0) lines.push(`  refs: ${refs.join(', ')}`);
    return lines;
  }

  private renderMessages(
    channelId: string,
    fileDate: string,
    messages: SlackMessage[],
    relPath: string,
  ): string {
    const lines = messages.flatMap((message) =>
      this.renderMessage(channelId, fileDate, message, relPath),
    );
    return `${lines.join('\n')}\n`;
  }

  private recordUnparsed(channelId: string, channel: ChannelState, chunks: string[]): void {
    if (chunks.length === 0) return;
    const date = localDate(this.runAt, this.config.timezone);
    const relPath = `${this.channelFolder(channelId, channel)}/_unparsed/${date}-${this.runAt.getTime()}-${chunks.length}.md`;
    const outcome = this.store.writeDocument(
      {
        relPath,
        source: 'slack',
        frontmatter: { kind: 'unparsed', channel_id: channelId },
        body: `${chunks.map((chunk) => `\`\`\`\n${chunk}\n\`\`\``).join('\n\n')}\n`,
      },
      this.runAt,
    );
    this.recordWrite(relPath, outcome);
    this.changes.warnings.push(
      `${chunks.length} Slack block(s) could not be parsed, raw text in ${relPath}`,
    );
  }

  private recordWrite(relPath: string, outcome: 'added' | 'updated' | 'unchanged'): void {
    if (outcome === 'added') this.changes.added.push(relPath);
    else if (outcome === 'updated') this.changes.updated.push(relPath);
  }

  private localStamp(date: Date): string {
    const at = localTime(date, this.config.timezone);
    return `${at.date} ${at.time} ${at.offset}`;
  }

  private recordDelete(relPath: string): void {
    if (this.store.markDeleted(relPath, this.runAt, this.localStamp(this.runAt))) {
      this.changes.deleted.push(relPath);
    }
    for (const id of this.indexByFile.get(relPath) ?? []) {
      const entry = this.index.messages[id];
      if (entry?.file === relPath) entry.deleted = true;
    }
  }

  private indexMessages(
    relPath: string,
    channelId: string,
    messages: SlackMessage[],
    threadId?: string,
  ): void {
    const ids = new Set(messages.map((message) => slackMessageId(channelId, message.ts)));
    for (const id of this.indexByFile.get(relPath) ?? []) {
      const entry = this.index.messages[id];
      if (!ids.has(id) && entry?.file === relPath) entry.deleted = true;
    }
    for (const message of messages) {
      const id = slackMessageId(channelId, message.ts);
      const previous = this.index.messages[id];
      if (previous && previous.file !== relPath) this.indexByFile.get(previous.file)?.delete(id);
      this.index.messages[id] = {
        file: relPath,
        channel_id: channelId,
        ...(threadId ? { thread_id: threadId } : {}),
        at: this.localStamp(tsToDate(message.ts)),
      };
    }
    this.indexByFile.set(relPath, new Set([...(this.indexByFile.get(relPath) ?? []), ...ids]));
  }
}
