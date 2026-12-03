import { slackMessageId } from './slackParser.js';

export interface SlackForward {
  author: string;
  sourceId?: string;
  text: string;
  truncated: boolean;
}

export interface SlackMessageParts {
  own: string;
  forwards: SlackForward[];
}

export interface SlackFormatContext {
  userName?: (userId: string) => string | undefined;
  userGroup?: (groupId: string) => string | undefined;
  channelName?: (channelId: string) => string | undefined;
  keepEmojis?: ReadonlySet<string>;
}

const PERMALINK =
  /https?:\/\/[\w.-]*slack\.com\/archives\/([CDG][A-Z0-9]+)\/p(\d{10})(\d{6})(?:\?[^\s|>)\]]*)?/g;
const TRUNCATION_HINT =
  /\s*—\s*use slack_read_thread or slack_read_channel to read it in context\s*$/;
const FORWARD_HEADER =
  /^Forwarded message(?: from (.+?))?(?: \((https?:\/\/[^)\s]+)\))?:[ \t]?(.*)$/;
const SYSTEM_MESSAGE =
  /^(?:\S.*?\s)?(?:has joined the channel|has left the channel|was added to the channel|was removed from the channel|made updates to a canvas tab|pinned a message|unpinned a message|renamed the channel|archived the channel|un-?archived the channel|set the channel (?:topic|purpose|description))\b/i;
const EMOJI = /:([a-z0-9+][a-z0-9_+'-]*)(?:::skin-tone-\d)?:/gi;
const UNNAMED_USER = /<@([UW][A-Z0-9]+)>/g;

const permalinkId = (channelId: string, seconds: string, micros: string): string =>
  slackMessageId(channelId, `${seconds}.${micros}`);

export const findUnresolvedUserIds = (text: string): string[] =>
  Array.from(new Set(Array.from(text.matchAll(UNNAMED_USER)).map((match) => match[1])));

export const isSystemMessage = (text: string): boolean =>
  SYSTEM_MESSAGE.test(text.trim()) && !text.trim().includes('\n');

export const splitForwards = (text: string): SlackMessageParts => {
  const own: string[] = [];
  const forwards: SlackForward[] = [];
  let current: SlackForward | undefined;
  let currentLines: string[] = [];
  const close = () => {
    if (!current) return;
    let body = currentLines.join('\n').trimEnd();
    if (TRUNCATION_HINT.test(body)) {
      body = body.replace(TRUNCATION_HINT, '');
      current.truncated = true;
    }
    current.text = body;
    forwards.push(current);
  };
  for (const line of text.split('\n')) {
    const header = line.match(FORWARD_HEADER);
    if (header) {
      close();
      const source = header[2] ? Array.from(header[2].matchAll(PERMALINK))[0] : undefined;
      current = {
        author: header[1]?.trim() || 'unknown',
        sourceId: source ? permalinkId(source[1], source[2], source[3]) : undefined,
        text: '',
        truncated: false,
      };
      currentLines = header[3] ? [header[3]] : [];
    } else if (current) {
      currentLines.push(line);
    } else {
      own.push(line);
    }
  }
  close();
  return { own: own.join('\n').trim(), forwards };
};

export const extractReferenceIds = (text: string): string[] =>
  Array.from(
    new Set(
      Array.from(text.matchAll(PERMALINK)).map((match) =>
        permalinkId(match[1], match[2], match[3]),
      ),
    ),
  );

const decodeEntities = (text: string): string =>
  text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');

export const formatSlackText = (text: string, context: SlackFormatContext = {}): string => {
  const formatted = text
    .replace(/<@([UW][A-Z0-9]+)\|([^>]+)>/g, '@$2')
    .replace(UNNAMED_USER, (_match, id: string) => `@${context.userName?.(id) ?? 'unknown-user'}`)
    .replace(/<@([^<>|]*)>/g, '@$1')
    .replace(/<#[CG][A-Z0-9]+\|([^<>]*)>/g, '#$1')
    .replace(/<#([CG][A-Z0-9]+)>/g, (_match, id: string) => `#${context.channelName?.(id) ?? id}`)
    .replace(/<!(here|channel|everyone)(?:\|[^<>]*)?>/g, '@$1')
    .replace(
      /<!subteam\^([^<>|]+)(?:\|([^<>]*))?>/g,
      (_match, id: string, label?: string) => label || context.userGroup?.(id) || `@subteam:${id}`,
    )
    .replace(/<![^<>|]+\|([^<>]+)>/g, '$1')
    .replace(/<mailto:[^|>]+\|([^>]+)>/g, '$1')
    .replace(/<(https?:\/\/[^|>]+)\|([^>]+)>/g, (_match, url: string, label: string) =>
      label === url ? url : `[${label}](${url})`,
    )
    .replace(/<(https?:\/\/[^>]+)>/g, '$1')
    .replace(
      /\[([^\]]*)\]\((https?:\/\/[\w.-]*slack\.com\/archives\/[^)]+)\)/g,
      (match, label, url) => {
        const ids = extractReferenceIds(url);
        return ids.length ? `${label} (${ids[0]})` : match;
      },
    )
    .replace(PERMALINK, (_match, channel: string, seconds: string, micros: string) =>
      permalinkId(channel, seconds, micros),
    )
    .replace(EMOJI, (match: string, name: string, offset: number, source: string) => {
      if (/^\d+$/.test(name) || /\d/.test(source[offset - 1] ?? '')) return match;
      return context.keepEmojis?.has(name.toLowerCase()) ? `:${name.toLowerCase()}:` : '';
    })
    .replace(/(^|[\s(])\*([^*\n]+?)\*(?=$|[\s).,!?:;])/gm, '$1**$2**');
  return decodeEntities(formatted)
    .split('\n')
    .map((line) => line.replace(/(\S)[ \t]{2,}(?=\S)/g, '$1 ').replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
};
