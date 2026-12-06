import TurndownService from 'turndown';

export interface ConfluenceConvertContext {
  infoEmojis: ReadonlySet<string>;
  pageLinks: Set<string>;
  warnings: string[];
}

const IMAGE_EXTENSIONS = /\.(png|jpe?g|gif|webp|svg|bmp|tiff?|heic)$/i;

const DROPPED_MACROS = new Set([
  'toc',
  'toc-zone',
  'children',
  'pagetree',
  'pagetreesearch',
  'recently-updated',
  'recently-updated-dashboard',
  'contributors',
  'contributors-summary',
  'anchor',
  'livesearch',
  'create-from-template',
  'content-by-label',
  'page-index',
  'attachments',
  'profile',
  'space-details',
  'blog-posts',
  'popular-labels',
  'related-labels',
  'listlabels',
]);

const DIAGRAM_MACROS = new Set([
  'drawio',
  'inc-drawio',
  'drawio-sketch',
  'gliffy',
  'mermaid',
  'mermaid-cloud',
  'plantuml',
  'lucidchart',
]);

const INCLUDE_MACROS = new Set(['include', 'excerpt-include']);

const PANEL_TYPES = new Set(['info', 'note', 'warning', 'success', 'error', 'tip']);

const BLOCK_IN_CELL =
  'ul, ol, pre, table, h1, h2, h3, h4, h5, h6, blockquote, div[data-type^="panel"]';

const SLACK_PERMALINK =
  /^https?:\/\/[\w-]+\.slack\.com\/archives\/([A-Z0-9]+)\/p(\d{10})(\d{6})(?:\?[^\s]*)?$/;

export const tinyLinkToId = (key: string): string | undefined => {
  if (!/^[A-Za-z0-9_-]+$/.test(key)) return undefined;
  let base64 = key.replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % 4) base64 += '=';
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length === 0 || bytes.length > 8) return undefined;
  let id = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) id = id * 256n + BigInt(bytes[i]);
  return id > 0n ? id.toString() : undefined;
};

export const confluencePageId = (href: string): string | undefined => {
  const page = href.match(/\/wiki\/spaces\/[^/]+\/(?:pages|blog\/\d{4}\/\d{2}\/\d{2})\/(\d+)/);
  if (page) return page[1];
  const query = href.match(/\/wiki\/.*[?&]pageId=(\d+)/);
  if (query) return query[1];
  const tiny = href.match(/\/wiki\/x\/([A-Za-z0-9_-]+)/);
  if (tiny) return tinyLinkToId(tiny[1]);
  return undefined;
};

const macroParams = (node: HTMLElement): Record<string, string> => {
  const raw = node.getAttribute('data-parameters');
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    const params = parsed?.macroParams ?? parsed ?? {};
    const result: Record<string, string> = {};
    for (const [name, value] of Object.entries<any>(params)) {
      const text = typeof value === 'string' ? value : value?.value;
      if (typeof text === 'string' && text.trim()) result[name] = text.trim();
    }
    return result;
  } catch {
    return {};
  }
};

const isMedia = (node: HTMLElement): boolean => node.getAttribute?.('data-type') === 'media';

const isExtension = (node: HTMLElement): boolean =>
  ['extension', 'inline-extension', 'bodied-extension'].includes(
    node.getAttribute?.('data-type') ?? '',
  );

const mediaPlaceholder = (node: HTMLElement): string => {
  const name =
    node.getAttribute('data-alt') ||
    node.getAttribute('data-file-name') ||
    node.getAttribute('data-url') ||
    '';
  const mediaType = node.getAttribute('data-media-type') ?? '';
  const isImage = !name || IMAGE_EXTENSIONS.test(name) || mediaType === 'external';
  const kind = isImage ? 'resim' : 'dosya';
  return name ? `[${kind}: ${name}]` : `[${kind}]`;
};

const quote = (text: string): string =>
  text
    .split('\n')
    .map((line) => (line ? `> ${line}` : '>'))
    .join('\n');

const cellText = (markdown: string): string =>
  markdown
    .trim()
    .replace(/\n{2,}/g, '\n')
    .replace(/\n/g, '<br>')
    .replace(/\|/g, '\\|');

const headingText = (markdown: string): string =>
  markdown
    .replace(/^#+\s*/, '')
    .replace(/\*\*/g, '')
    .replace(/:$/, '')
    .trim();

const createTurndown = (ctx: ConfluenceConvertContext): TurndownService => {
  const extension = (node: HTMLElement, content: string): string => {
    const key = (node.getAttribute('data-extension-key') ?? '').toLowerCase();
    const params = macroParams(node);
    const inline = node.getAttribute('data-type') === 'inline-extension';
    const wrap = (text: string) => (inline ? text : `\n\n${text}\n\n`);
    if (DROPPED_MACROS.has(key)) return '';
    if (INCLUDE_MACROS.has(key)) {
      const target = params.pageId ?? params[''] ?? params.page ?? params.name;
      if (target && /^\d+$/.test(target)) {
        ctx.pageLinks.add(target);
        return wrap(`[include: confluence:${target}]`);
      }
      return wrap(target ? `[include: ${target}]` : '[include]');
    }
    if (key === 'jira' || key === 'jiraissues') {
      if (params.key) return params.key;
      const jql = params.jqlQuery ?? params.jql;
      return jql ? wrap(`[jira-query: ${jql}]`) : wrap('[jira-query]');
    }
    if (DIAGRAM_MACROS.has(key)) {
      const name = params.diagramDisplayName ?? params.diagramName ?? params.name ?? key;
      return wrap(`[diagram: ${name}]`);
    }
    if ((key === 'code' || key === 'noformat') && content.trim()) {
      const language = params.language ?? '';
      return `\n\n\`\`\`${language}\n${content.replace(/^\n+|\n+$/g, '')}\n\`\`\`\n\n`;
    }
    if (key === 'expand' && content.trim()) {
      return `\n\n${params.title ? `**${params.title}**\n\n` : ''}${content.trim()}\n\n`;
    }
    if (content.trim()) return inline ? content : `\n\n${content.trim()}\n\n`;
    ctx.warnings.push(`unknown macro "${key || 'unnamed'}"`);
    return wrap(`[macro: ${key || 'unnamed'}]`);
  };

  const td = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
    emDelimiter: '_',
    hr: '---',
    blankReplacement: (_content, node) => {
      const element = node as HTMLElement;
      if (isMedia(element)) return `\n\n${mediaPlaceholder(element)}\n\n`;
      if (isExtension(element)) return extension(element, '');
      const nested =
        typeof element.querySelectorAll === 'function'
          ? (Array.from(element.querySelectorAll('[data-type="media"]')) as HTMLElement[])
          : [];
      if (nested.length) return nested.map((m) => `\n\n${mediaPlaceholder(m)}\n\n`).join('');
      return (node as any).isBlock ? '\n\n' : '';
    },
  });
  td.escape = (text: string) => text;
  td.remove(['style', 'script']);

  td.addRule('media', {
    filter: (node) => isMedia(node),
    replacement: (_content, node) => `\n\n${mediaPlaceholder(node as HTMLElement)}\n\n`,
  });

  td.addRule('extension', {
    filter: (node) => isExtension(node),
    replacement: (content, node) => extension(node as HTMLElement, content),
  });

  td.addRule('emoji', {
    filter: (node) => node.getAttribute?.('data-type') === 'emoji',
    replacement: (_content, node) => {
      const name = ((node as HTMLElement).getAttribute('data-shortname') ?? '')
        .replace(/^:|:$/g, '')
        .replace(/::skin-tone-\d$/, '');
      return name && ctx.infoEmojis.has(name) ? `:${name}:` : '';
    },
  });

  td.addRule('panel', {
    filter: (node) =>
      node.nodeName === 'DIV' && (node.getAttribute('data-type') ?? '').startsWith('panel'),
    replacement: (content, node) => {
      const type = ((node as HTMLElement).getAttribute('data-type') ?? '').replace(/^panel-?/, '');
      const tag = PANEL_TYPES.has(type) ? type.toUpperCase() : 'NOTE';
      const body = content.trim();
      return body ? `\n\n${quote(`[!${tag}]\n${body}`)}\n\n` : '';
    },
  });

  td.addRule('expand', {
    filter: (node) =>
      node.nodeName === 'DIV' &&
      ['expand', 'nestedExpand', 'nested-expand'].includes(node.getAttribute('data-type') ?? ''),
    replacement: (content, node) => {
      const title = (node as HTMLElement).getAttribute('data-title');
      return `\n\n${title ? `**${title}**\n\n` : ''}${content.trim()}\n\n`;
    },
  });

  td.addRule('status', {
    filter: (node) => node.getAttribute?.('data-type') === 'status',
    replacement: (content) => (content.trim() ? `[STATUS: ${content.trim()}]` : ''),
  });

  td.addRule('strikethrough', {
    filter: (node) => ['DEL', 'S', 'STRIKE'].includes(node.nodeName),
    replacement: (content) => (content.trim() ? `~~${content}~~` : ''),
  });

  td.addRule('link', {
    filter: (node) => node.nodeName === 'A' && !!node.getAttribute('href'),
    replacement: (content, node) => {
      const href = (node as HTMLElement).getAttribute('href')!.trim();
      const text = content.trim();
      const pageId = confluencePageId(href);
      if (pageId) {
        ctx.pageLinks.add(pageId);
        let label = text;
        if (!label || label === href) {
          try {
            label =
              JSON.parse((node as HTMLElement).getAttribute('data-confluence-metadata') ?? '{}')
                ?.contentTitle ?? '';
          } catch {
            label = '';
          }
        }
        return `[${label || pageId}](confluence:${pageId})`;
      }
      const slack = href.match(SLACK_PERMALINK);
      if (slack) {
        const id = `slack:${slack[1]}/${slack[2]}.${slack[3]}`;
        return !text || text === href ? id : `[${text}](${id})`;
      }
      const jiraKey = href.match(/\/browse\/([A-Z][A-Z0-9_]+-\d+)(?:[?#].*)?$/)?.[1];
      if (jiraKey && (!text || text === jiraKey || text === href)) return jiraKey;
      if (!text || text === href) return href;
      return `[${text}](${href})`;
    },
  });

  td.addRule('mention', {
    filter: (node) =>
      node.getAttribute?.('data-type') === 'mention' ||
      (node.nodeName === 'A' &&
        (node.hasAttribute('data-account-id') ||
          /\buser-mention\b/.test(node.getAttribute('class') ?? ''))),
    replacement: (content) => {
      const name = content.trim().replace(/^@/, '');
      return name ? `@${name}` : '@unknown-user';
    },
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

  const rowsOf = (table: HTMLElement): HTMLElement[][] =>
    (Array.from(table.querySelectorAll('tr')) as HTMLElement[])
      .filter((row) => row.closest('table') === table)
      .map(
        (row) =>
          Array.from(row.children).filter(
            (cell) => cell.nodeName === 'TD' || cell.nodeName === 'TH',
          ) as HTMLElement[],
      )
      .filter((cells) => cells.length > 0);

  const isComplex = (cell: HTMLElement): boolean =>
    !!cell.querySelector(BLOCK_IN_CELL) ||
    Array.from(cell.children).filter((child) => child.nodeName === 'P' && child.textContent?.trim())
      .length > 1;

  const cellMarkdown = (cell: HTMLElement): string => convert(td, cell.innerHTML);

  td.addRule('table', {
    filter: 'table',
    replacement: (_content, node) => {
      const rows = rowsOf(node as HTMLElement);
      if (rows.length === 0) return '';
      const complex = rows.some((cells) => cells.some(isComplex));
      const headerRow = rows[0].every((cell) => cell.nodeName === 'TH');
      if (!complex) {
        const matrix = rows.map((cells) => cells.map((cell) => cellText(cellMarkdown(cell))));
        const width = Math.max(...matrix.map((cells) => cells.length));
        const line = (cells: string[]) =>
          `| ${Array.from({ length: width }, (_, i) => cells[i] ?? '').join(' | ')} |`;
        const separator = `| ${Array.from({ length: width }, () => '---').join(' | ')} |`;
        return `\n\n${[line(matrix[0]), separator, ...matrix.slice(1).map(line)].join('\n')}\n\n`;
      }
      const width = Math.max(...rows.map((cells) => cells.length));
      const body = headerRow ? rows.slice(1) : rows;
      const parts: string[] = [];
      if (width <= 1) {
        for (const cells of body) parts.push(cellMarkdown(cells[0]));
      } else if (width === 2) {
        for (const cells of body) {
          const left = cellMarkdown(cells[0]).split('\n');
          const firstLine = left.findIndex((line) => line.trim());
          const heading = firstLine >= 0 ? headingText(left[firstLine]) : '';
          const rest = left
            .slice(firstLine + 1)
            .join('\n')
            .trim();
          const right = cells[1] ? cellMarkdown(cells[1]) : '';
          parts.push([heading ? `### ${heading}` : '', rest, right].filter(Boolean).join('\n\n'));
        }
      } else {
        const headers = headerRow
          ? rows[0].map((cell) => headingText(cellMarkdown(cell)))
          : Array.from({ length: width }, (_, i) => `Sütun ${i + 1}`);
        for (const cells of body) {
          const title = headingText(cellMarkdown(cells[0]).split('\n')[0] ?? '');
          const fields = cells
            .slice(1)
            .map((cell, i) => {
              const value = cellMarkdown(cell);
              if (!value) return '';
              const name = headers[i + 1] || `Sütun ${i + 2}`;
              return value.includes('\n') ? `**${name}:**\n\n${value}` : `**${name}:** ${value}`;
            })
            .filter(Boolean);
          parts.push([title ? `#### ${title}` : '', ...fields].filter(Boolean).join('\n\n'));
        }
      }
      return `\n\n${parts.filter(Boolean).join('\n\n')}\n\n`;
    },
  });

  return td;
};

const convert = (td: TurndownService, html: string): string =>
  td
    .turndown(html)
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+$/gm, '')
    .replace(/^#{1,6}\s*$/gm, '')
    .replace(/^(#{1,6})\s{2,}/gm, '$1 ')
    .replace(/^>\s*$\n(?=>\s*$)/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

export const confluenceHtmlToMarkdown = (html: string, ctx: ConfluenceConvertContext): string =>
  convert(createTurndown(ctx), html);

const PLACEHOLDER = /\[(?:resim|dosya|macro|diagram|include|jira-query)(?::[^\]]*)?\]/g;

export const hasContent = (markdown: string): boolean =>
  markdown
    .split('\n')
    .filter((line) => !/^\s*#{1,6}\s/.test(line))
    .join('\n')
    .replace(PLACEHOLDER, ' ')
    .replace(/\[!(?:INFO|NOTE|WARNING|SUCCESS|ERROR|TIP)\]/g, ' ')
    .replace(/[*_`#>|~\-:\s]+/g, '')
    .trim().length > 0;

export const templateCandidateLines = (markdown: string, minChars: number): string[] => {
  const result: string[] = [];
  let inFence = false;
  for (const line of markdown.split('\n')) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || /^\s*(#{1,6}\s|\|)/.test(line)) continue;
    const text = normalizeLine(line);
    if (text.length >= minChars) result.push(text);
  }
  return result;
};

export const normalizeLine = (line: string): string =>
  line
    .replace(/[*_`>~]/g, '')
    .replace(/^\s*(?:[-+]|\d+\.)\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();

export const removeLines = (markdown: string, drop: (normalized: string) => boolean): string => {
  const out: string[] = [];
  let inFence = false;
  for (const line of markdown.split('\n')) {
    if (/^\s*```/.test(line)) inFence = !inFence;
    if (!inFence && !/^\s*(#{1,6}\s|\|)/.test(line) && drop(normalizeLine(line))) continue;
    out.push(line);
  }
  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
};

const SECRET_KEY =
  'password|passwd|pwd|şifre|sifre|parola|secret|client[_ -]?secret|api[_ -]?key|apikey|access[_ -]?token|token';
const SECRET_VALUE = new RegExp(
  `((?<![\\p{L}\\p{N}_])(?:${SECRET_KEY})(?![\\p{L}\\p{N}_])(?:\\*\\*)?\\s*[:=]\\s*(?:\\*\\*)?[ \\t]*)([^\\s;,|\`*\\[][^\\s;,|\`]*)`,
  'giu',
);
const SECRET_HEADER = new RegExp(`^(?:\\*\\*)?(?:${SECRET_KEY})(?:\\*\\*)?$`, 'iu');
const REDACTED = '[redacted]';

const splitRow = (line: string): string[] =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((cell) => cell.trim());

export const redactSecrets = (markdown: string): { markdown: string; count: number } => {
  let count = 0;
  const lines = markdown.split('\n');
  let secretColumns: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const isRow = /^\s*\|/.test(line);
    if (!isRow) {
      secretColumns = [];
    } else if (/^\s*\|[\s:|-]+\|\s*$/.test(line)) {
      continue;
    } else if (i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
      secretColumns = splitRow(line)
        .map((cell, index) => (SECRET_HEADER.test(cell) ? index : -1))
        .filter((index) => index >= 0);
    } else if (secretColumns.length) {
      const cells = splitRow(line);
      let changed = false;
      for (const index of secretColumns) {
        if (cells[index] && cells[index] !== '-' && cells[index] !== REDACTED) {
          cells[index] = REDACTED;
          changed = true;
          count++;
        }
      }
      if (changed) lines[i] = `| ${cells.join(' | ')} |`;
    }
    lines[i] = lines[i].replace(SECRET_VALUE, (_match, key: string) => {
      count++;
      return `${key}${REDACTED}`;
    });
  }
  return { markdown: lines.join('\n'), count };
};
