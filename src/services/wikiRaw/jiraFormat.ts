import TurndownService from 'turndown';

export interface MediaRef {
  id?: string;
  alt?: string;
}

export type MediaResolver = (media: MediaRef) => string;

const HTML_START =
  /^\s*<(p|h[1-6]|ul|ol|table|div|figure|pre|blockquote|span|a|strong|em|code|br|hr)[\s>/]/i;

export const looksLikeHtml = (value: string): boolean => HTML_START.test(value);

const cellText = (markdown: string): string =>
  markdown
    .trim()
    .replace(/\n{2,}/g, '\n')
    .replace(/\n/g, '<br>')
    .replace(/\|/g, '\\|');

const PANEL_TITLES: Record<string, string> = {
  info: 'Bilgi',
  note: 'Not',
  warning: 'Uyarı',
  error: 'Hata',
  success: 'Başarılı',
  tip: 'İpucu',
};

const isMedia = (node: HTMLElement): boolean =>
  node.nodeName === 'DIV' && node.getAttribute('data-type') === 'media';

const createTurndown = (resolveMedia: MediaResolver): TurndownService => {
  const media = (node: HTMLElement): string => {
    const markdown = resolveMedia({
      id: node.getAttribute('data-id') ?? undefined,
      alt: node.getAttribute('data-alt') ?? undefined,
    });
    return markdown ? `\n\n${markdown}\n\n` : '';
  };
  const td = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
    emDelimiter: '_',
    hr: '---',
    blankReplacement: (_content, node) => {
      const element = node as HTMLElement;
      const nested =
        typeof element.querySelectorAll === 'function'
          ? Array.from(element.querySelectorAll('div[data-type="media"]'))
          : [];
      const found = isMedia(element) ? [element] : (nested as HTMLElement[]);
      if (found.length) return found.map(media).join('');
      return (node as any).isBlock ? '\n\n' : '';
    },
  });
  td.escape = (text: string) => text;
  td.remove(['style', 'script']);

  td.addRule('media', {
    filter: (node) => isMedia(node),
    replacement: (_content, node) => media(node as HTMLElement),
  });

  td.addRule('panel', {
    filter: (node) => node.nodeName === 'DIV' && node.hasAttribute('data-panel-type'),
    replacement: (content, node) => {
      const type = (node as HTMLElement).getAttribute('data-panel-type') ?? '';
      const title = PANEL_TITLES[type] ?? type;
      const lines = content.trim().split('\n');
      if (title) lines[0] = `**${title}:** ${lines[0]}`;
      return `\n\n${lines.map((line) => (line ? `> ${line}` : '>')).join('\n')}\n\n`;
    },
  });

  td.addRule('expand', {
    filter: (node) =>
      node.nodeName === 'DIV' &&
      ['expand', 'nestedExpand'].includes(node.getAttribute('data-type') ?? ''),
    replacement: (content, node) => {
      const title = (node as HTMLElement).getAttribute('data-title');
      return `\n\n${title ? `**${title}**\n\n` : ''}${content.trim()}\n\n`;
    },
  });

  td.addRule('status', {
    filter: (node) => node.nodeName === 'SPAN' && node.getAttribute('data-type') === 'status',
    replacement: (content) => (content.trim() ? `[${content.trim()}]` : ''),
  });

  td.addRule('strikethrough', {
    filter: (node) => ['DEL', 'S', 'STRIKE'].includes(node.nodeName),
    replacement: (content) => (content.trim() ? `~~${content}~~` : ''),
  });

  td.addRule('listItem', {
    filter: 'li',
    replacement: (content, node) => {
      const body = content
        .replace(/^\n+/, '')
        .replace(/\n+$/, '')
        .replace(/\n{2,}/g, '\n')
        .replace(/\n/g, '\n  ');
      let prefix = '- ';
      const parent = node.parentNode as HTMLElement | null;
      if (parent?.nodeName === 'OL') {
        const start = Number(parent.getAttribute('start') ?? '1') || 1;
        const index = Array.prototype.indexOf.call(parent.children, node);
        prefix = `${start + index}. `;
      }
      return `${prefix}${body}${node.nextSibling ? '\n' : ''}`;
    },
  });

  td.addRule('table', {
    filter: 'table',
    replacement: (_content, node) => {
      const rows = Array.from((node as HTMLElement).querySelectorAll('tr'));
      const matrix = rows
        .map((row) =>
          Array.from(row.children)
            .filter((cell) => cell.nodeName === 'TD' || cell.nodeName === 'TH')
            .map((cell) => cellText(td.turndown((cell as HTMLElement).innerHTML))),
        )
        .filter((cells) => cells.length > 0);
      if (matrix.length === 0) return '';
      const width = Math.max(...matrix.map((cells) => cells.length));
      const line = (cells: string[]) =>
        `| ${Array.from({ length: width }, (_, i) => cells[i] ?? '').join(' | ')} |`;
      const separator = `| ${Array.from({ length: width }, () => '---').join(' | ')} |`;
      return `\n\n${[line(matrix[0]), separator, ...matrix.slice(1).map(line)].join('\n')}\n\n`;
    },
  });

  return td;
};

export const htmlToMarkdown = (html: string, resolveMedia: MediaResolver): string =>
  createTurndown(resolveMedia)
    .turndown(html)
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

export const richTextToMarkdown = (value: string, resolveMedia: MediaResolver): string =>
  looksLikeHtml(value) ? htmlToMarkdown(value, resolveMedia) : value.trim();

export const plainText = (markdown: string): string =>
  markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/[*_`#>|~-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const PLACEHOLDER_LINE = /^\s*(?:[-*\d.)\s]*)\[[^\]]+\]\s*$/;

export const isPlaceholderOnly = (markdown: string): boolean => {
  const lines = markdown
    .split('\n')
    .map((line) => line.replace(/[*_`#>]/g, '').trim())
    .filter(Boolean);
  if (lines.length === 0) return true;
  const placeholders = lines.filter((line) => PLACEHOLDER_LINE.test(line)).length;
  return placeholders > 0 && placeholders / lines.length >= 0.5;
};

const namedValue = (value: any): string | undefined => {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string') return value.trim() || undefined;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value === 'object' && !Array.isArray(value)) {
    for (const key of ['displayName', 'name', 'value', 'key', 'title']) {
      if (typeof value[key] === 'string' && value[key].trim()) {
        const child = value.child ? namedValue(value.child) : undefined;
        return child ? `${value[key].trim()} > ${child}` : value[key].trim();
      }
    }
  }
  return undefined;
};

export const customFieldMarkdown = (
  value: unknown,
  resolveMedia: MediaResolver,
): string | undefined => {
  if (value === null || value === undefined) return undefined;
  if (Array.isArray(value)) {
    const items = value.map(namedValue).filter((item): item is string => !!item);
    return items.length ? items.join(', ') : undefined;
  }
  if (typeof value === 'string') {
    const markdown = richTextToMarkdown(value, resolveMedia);
    return markdown || undefined;
  }
  return namedValue(value);
};

export interface JiraMentions {
  jira: string[];
  slack: string[];
  gitlab: string[];
  urls: string[];
}

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const SLACK_PERMALINK =
  /https?:\/\/[\w-]+\.slack\.com\/archives\/([A-Z0-9]+)\/p(\d{10})(\d{6})(?:\?[^\s)"'>\]]*)?/g;

export const extractMentions = (
  text: string,
  options: { projects: ReadonlySet<string>; selfKey?: string; gitlabUrl?: string },
): JiraMentions => {
  const jira = new Set<string>();
  for (const match of text.matchAll(/(?<![A-Za-z0-9_])([A-Z][A-Z0-9_]{0,15})-(\d+)(?!\d)/g)) {
    const key = `${match[1]}-${match[2]}`;
    if (options.projects.has(match[1]) && key !== options.selfKey) jira.add(key);
  }
  const slack = new Set<string>();
  for (const match of text.matchAll(SLACK_PERMALINK)) {
    slack.add(`slack:${match[1]}/${match[2]}.${match[3]}`);
    const threadTs = match[0].match(/thread_ts=(\d+\.\d+)/)?.[1];
    if (threadTs) slack.add(`slack:${match[1]}/${threadTs}`);
  }
  const gitlab = new Set<string>();
  if (options.gitlabUrl) {
    const pattern = new RegExp(`${escapeRegExp(options.gitlabUrl)}/([^\\s)"'<>\\]#?]+)`, 'g');
    for (const match of text.matchAll(pattern)) {
      const [project, rest = ''] = match[1].replace(/[.,;:/]+$/, '').split('/-/');
      if (!project.includes('/')) continue;
      const mergeRequest = rest.match(/^merge_requests\/(\d+)/)?.[1];
      gitlab.add(mergeRequest ? `${project}!${mergeRequest}` : project);
    }
  }
  const urls = new Set<string>();
  for (const match of text.matchAll(/https?:\/\/[^\s)"'<>\]]+/g)) {
    urls.add(match[0].replace(/[.,;:]+$/, ''));
  }
  return {
    jira: Array.from(jira).sort(),
    slack: Array.from(slack).sort(),
    gitlab: Array.from(gitlab).sort(),
    urls: Array.from(urls),
  };
};

export const parseJiraDate = (value: string | undefined | null): Date | undefined => {
  if (!value) return undefined;
  const normalized = value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? undefined : date;
};
