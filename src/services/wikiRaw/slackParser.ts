export interface SlackFileRef {
  id: string;
  name: string;
  mimeType: string;
  sizeText: string;
  sizeBytes: number | null;
}

export interface SlackReaction {
  name: string;
  count: number;
  users?: string[];
}

export interface SlackMessage {
  ts: string;
  author: string;
  authorId: string;
  timeText: string;
  text: string;
  files: SlackFileRef[];
  reactions: SlackReaction[];
  replyCount: number;
  latestReplyText?: string;
}

export interface SlackChannelPage {
  channelId?: string;
  channelName?: string;
  messages: SlackMessage[];
  unparsed: string[];
  nextCursor?: string;
}

export interface SlackThreadPage {
  parent?: SlackMessage;
  replies: SlackMessage[];
  unparsed: string[];
  nextCursor?: string;
}

export interface ToolTextPayload {
  [key: string]: unknown;
}

export const getToolText = (result: any): string => {
  const content: any[] = Array.isArray(result?.content) ? result.content : [];
  return content
    .filter((item) => item?.type === 'text' && typeof item.text === 'string')
    .map((item) => item.text as string)
    .join('\n');
};

export const parseToolPayload = (result: any): ToolTextPayload => {
  const text = getToolText(result);
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as ToolTextPayload;
    }
  } catch {
    return { text };
  }
  return { text };
};

export const parseCursor = (paginationInfo: unknown): string | undefined => {
  if (typeof paginationInfo !== 'string') return undefined;
  const match = paginationInfo.match(/cursor:?\s*[`"]([^`"\s]+)[`"]/);
  return match ? match[1] : undefined;
};

const SIZE_UNITS: Record<string, number> = {
  B: 1,
  KB: 1024,
  MB: 1024 * 1024,
  GB: 1024 * 1024 * 1024,
};

export const parseSizeText = (sizeText: string): number | null => {
  const match = sizeText.trim().match(/^([\d.]+)\s*(B|KB|MB|GB)$/i);
  if (!match) return null;
  return Math.round(parseFloat(match[1]) * SIZE_UNITS[match[2].toUpperCase()]);
};

export const parseFilesLine = (line: string): SlackFileRef[] => {
  const files: SlackFileRef[] = [];
  const pattern = /(.+?) \(ID: (F[A-Z0-9]+), ([^,()]+), ([^()]+?)\)(?:,\s*|$)/g;
  for (const match of line.matchAll(pattern)) {
    const sizeText = match[4].trim();
    files.push({
      id: match[2],
      name: match[1].trim(),
      mimeType: match[3].trim(),
      sizeText,
      sizeBytes: parseSizeText(sizeText),
    });
  }
  return files;
};

export const parseReactionsLine = (line: string): SlackReaction[] =>
  Array.from(line.matchAll(/([\w+\-:']+) \((\d+)\)/g)).map((match) => ({
    name: match[1],
    count: parseInt(match[2], 10),
  }));

const parseThreadLine = (line: string): { count: number; latest?: string } | null => {
  const match = line.match(/^(\d+) repl(?:y|ies)(?: \(latest: ([^)]+)\))?/);
  if (!match) return null;
  return { count: parseInt(match[1], 10), latest: match[2]?.trim() };
};

const stripQuote = (line: string): string => line.replace(/^> ?/, '');

const parseBody = (
  lines: string[],
): Pick<SlackMessage, 'text' | 'files' | 'reactions' | 'replyCount' | 'latestReplyText'> => {
  const body = lines.filter((line) => line.startsWith('>')).map(stripQuote);
  const result: Pick<
    SlackMessage,
    'text' | 'files' | 'reactions' | 'replyCount' | 'latestReplyText'
  > = { text: '', files: [], reactions: [], replyCount: 0 };
  const text: string[] = [];
  for (const line of body) {
    const meta = line.match(/^(Thread|Reactions|Files): (.*)$/);
    const thread = meta?.[1] === 'Thread' ? parseThreadLine(meta[2]) : null;
    const reactions = meta?.[1] === 'Reactions' ? parseReactionsLine(meta[2]) : [];
    const files = meta?.[1] === 'Files' ? parseFilesLine(meta[2]) : [];
    if (thread) {
      result.replyCount = thread.count;
      result.latestReplyText = thread.latest;
    } else if (reactions.length > 0) {
      result.reactions = reactions;
    } else if (files.length > 0) {
      result.files = files;
    } else {
      text.push(line);
    }
  }
  result.text = text.join('\n').trim();
  return result;
};

const splitAuthor = (value: string): { author: string; authorId: string } | null => {
  const match = value.trim().match(/^(.*?)(?:\s+<[^>]*>)?\s+\(([UBW][A-Z0-9]+)\)$/);
  if (!match) return null;
  return { author: match[1].trim(), authorId: match[2] };
};

const CHANNEL_HEADER = /^Channel: #(.+?) \(([A-Z0-9]+)\)/m;
const MESSAGE_HEADER = /^(.*) at (.+?) ===\s*\nMessage TS: (\d+\.\d+)\s*\n?([\s\S]*)$/;

export const parseChannelPage = (payload: ToolTextPayload): SlackChannelPage => {
  const text = typeof payload.messages === 'string' ? payload.messages : '';
  const page: SlackChannelPage = {
    messages: [],
    unparsed: [],
    nextCursor: parseCursor(payload.pagination_info),
  };
  const header = text.match(CHANNEL_HEADER);
  if (header) {
    page.channelName = header[1];
    page.channelId = header[2];
  }
  const chunks = text.split(/^=== Message from /m).slice(1);
  for (const chunk of chunks) {
    const match = chunk.match(MESSAGE_HEADER);
    const author = match ? splitAuthor(match[1]) : null;
    if (!match || !author) {
      page.unparsed.push(`=== Message from ${chunk}`.trim());
      continue;
    }
    page.messages.push({
      ts: match[3],
      ...author,
      timeText: match[2].trim(),
      ...parseBody(match[4].split('\n')),
    });
  }
  return page;
};

const parseFieldBlock = (block: string): SlackMessage | null => {
  const lines = block.split('\n');
  const field = (name: string): string | undefined =>
    lines
      .find((line) => line.startsWith(`${name}: `))
      ?.slice(name.length + 2)
      .trim();
  const from = field('From');
  const timeText = field('Time');
  const ts = field('Message TS');
  const author = from ? splitAuthor(from) : null;
  if (!author || !timeText || !ts || !/^\d+\.\d+$/.test(ts)) return null;
  return { ts, ...author, timeText, ...parseBody(lines) };
};

export const parseThreadPage = (payload: ToolTextPayload): SlackThreadPage => {
  const text = typeof payload.messages === 'string' ? payload.messages : '';
  const page: SlackThreadPage = {
    replies: [],
    unparsed: [],
    nextCursor: parseCursor(payload.pagination_info),
  };
  const parentMatch = text.match(
    /=== THREAD PARENT MESSAGE ===\s*\n([\s\S]*?)(?:\n=== THREAD REPLIES|$)/,
  );
  if (parentMatch) {
    const parent = parseFieldBlock(parentMatch[1]);
    if (parent) page.parent = parent;
    else page.unparsed.push(parentMatch[1].trim());
  }
  const repliesStart = text.search(/=== THREAD REPLIES/);
  const repliesText = repliesStart >= 0 ? text.slice(repliesStart) : '';
  for (const chunk of repliesText.split(/^--- Reply \d+ of \d+ ---\s*$/m).slice(1)) {
    const reply = parseFieldBlock(chunk.trim());
    if (reply) page.replies.push(reply);
    else if (chunk.trim()) page.unparsed.push(chunk.trim());
  }
  return page;
};

export const parseReactionUsers = (payload: ToolTextPayload): Map<string, string[]> => {
  const text =
    typeof payload.result === 'string'
      ? payload.result
      : typeof payload.text === 'string'
        ? payload.text
        : '';
  const users = new Map<string, string[]>();
  for (const line of text.split('\n')) {
    const match = line.match(/^:(.+?):\s*×\s*\d+\s*—\s*(.*)$/);
    if (!match) continue;
    const names = Array.from(match[2].matchAll(/(.+?) \([UBW][A-Z0-9]+\)(?:,\s*|$)/g)).map((item) =>
      item[1].trim(),
    );
    users.set(match[1], names);
  }
  return users;
};

export const parseSlackTimeText = (timeText: string): Date | null => {
  const match = timeText
    .trim()
    .match(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-])(\d{2})(?::?(\d{2}))?$/);
  if (!match) return null;
  const date = new Date(`${match[1]}T${match[2]}${match[3]}${match[4]}:${match[5] ?? '00'}`);
  return Number.isNaN(date.getTime()) ? null : date;
};

export const slackMessageId = (channelId: string, ts: string): string => `slack:${channelId}/${ts}`;

export const extractSlackReferences = (text: string): string[] => {
  const ids = new Set<string>();
  for (const match of text.matchAll(
    /https?:\/\/[\w.-]*slack\.com\/archives\/([CDG][A-Z0-9]+)\/p(\d{10})(\d{6})(?:\?[^\s|>)]*thread_ts=(\d+\.\d+))?/g,
  )) {
    ids.add(slackMessageId(match[1], `${match[2]}.${match[3]}`));
  }
  return [...ids];
};

export interface SlackChannelInfo {
  id: string;
  name: string;
  type: string;
  archived: boolean;
  userId?: string;
}

export const parseChannelList = (
  payload: ToolTextPayload,
): { channels: SlackChannelInfo[]; nextCursor?: string } => {
  const text =
    typeof payload.result === 'string'
      ? payload.result
      : typeof payload.text === 'string'
        ? payload.text
        : '';
  const channels: SlackChannelInfo[] = [];
  for (const block of text.split(/^### /m).slice(1)) {
    const title = block.split('\n', 1)[0].trim();
    const id = block.match(/^- \*\*ID:\*\* ([CGD][A-Z0-9]+)/m)?.[1];
    const type = block.match(/^- \*\*Type:\*\* (.+)$/m)?.[1].trim() ?? 'unknown';
    const members = block.match(/^- \*\*Members:\*\*.*?with: (.+)$/m)?.[1];
    const dmWith = title.match(/^DM with (.+)$/)?.[1];
    const name = dmWith
      ? `dm-${dmWith.trim()}`
      : type === 'Group DM' && members
        ? `mpdm-${members
            .split(',')
            .map((member) => member.trim().replace(/^@/, ''))
            .join('--')}`
        : title.match(/^#?(\S+)/)?.[1];
    if (!name || !id) continue;
    const userId = block.match(/^- \*\*User ID:\*\* ([UW][A-Z0-9]+)/m)?.[1];
    channels.push({
      id,
      name,
      type,
      archived: /^- \*\*Archived:\*\* Yes/m.test(block),
      ...(userId ? { userId } : {}),
    });
  }
  return { channels, nextCursor: parseCursor(text) };
};
