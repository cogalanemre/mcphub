import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, Download, FileText, Folder, Image as ImageIcon } from 'lucide-react';
import { micromark } from 'micromark';
import { useTranslation } from 'react-i18next';
import type { WikiFileEntry, WikiFilePreview } from '../../../src/types/wiki';
import type { ApiResponse } from '@/types';
import { formatBytes } from '@/utils/contextCost';
import { apiGet, fetchWithInterceptors } from '@/utils/fetchInterceptor';
import { getApiUrl } from '@/utils/runtime';

interface FolderNode {
  name: string;
  path: string;
  folders: Map<string, FolderNode>;
  files: WikiFileEntry[];
}

const FRONTMATTER = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const IMAGE_EXTENSIONS = /\.(png|jpe?g|gif|webp)$/i;
const MARKDOWN_EXTENSIONS = /\.(md|markdown)$/i;

const buildTree = (files: WikiFileEntry[]): FolderNode => {
  const root: FolderNode = { name: '', path: '', folders: new Map(), files: [] };
  for (const file of files) {
    const parts = file.path.split('/');
    let node = root;
    for (const part of parts.slice(0, -1)) {
      const childPath = node.path ? `${node.path}/${part}` : part;
      if (!node.folders.has(part)) {
        node.folders.set(part, { name: part, path: childPath, folders: new Map(), files: [] });
      }
      node = node.folders.get(part)!;
    }
    node.files.push(file);
  }
  return root;
};

const resolveRelative = (fromFile: string, href: string): string | undefined => {
  try {
    const base = fromFile.split('/').map(encodeURIComponent).join('/');
    const target = new URL(href, `https://wiki.invalid/${base}`);
    if (target.origin !== 'https://wiki.invalid') return undefined;
    return decodeURIComponent(target.pathname.slice(1));
  } catch {
    return undefined;
  }
};

const fileEndpoint = (path: string) => `/wiki/file?${new URLSearchParams({ path })}`;

function FolderView({
  node,
  depth,
  filter,
  selectedPath,
  collapsed,
  onToggle,
  onSelect,
}: {
  node: FolderNode;
  depth: number;
  filter: string;
  selectedPath?: string;
  collapsed: Set<string>;
  onToggle: (path: string) => void;
  onSelect: (path: string) => void;
}) {
  const folders = [...node.folders.values()].sort((a, b) => a.name.localeCompare(b.name));
  const files = [...node.files].sort((a, b) => a.path.localeCompare(b.path));
  const indent = { paddingLeft: `${depth * 12 + 8}px` };
  return (
    <>
      {folders.map((folder) => {
        const isOpen = Boolean(filter) || !collapsed.has(folder.path);
        return (
          <div key={folder.path}>
            <button
              type="button"
              style={indent}
              aria-expanded={isOpen}
              onClick={() => onToggle(folder.path)}
              className="flex w-full cursor-pointer items-center gap-1.5 rounded-md py-1 pr-2 text-left text-sm font-medium hover:bg-[var(--hub-surface-hover)]"
            >
              <ChevronRight
                size={14}
                aria-hidden="true"
                className={`shrink-0 transition-transform ${isOpen ? 'rotate-90' : ''}`}
              />
              <Folder size={14} aria-hidden="true" className="shrink-0 text-[var(--hub-ink-3)]" />
              <span className="min-w-0 flex-1 truncate">{folder.name}</span>
            </button>
            {isOpen && (
              <FolderView
                node={folder}
                depth={depth + 1}
                filter={filter}
                selectedPath={selectedPath}
                collapsed={collapsed}
                onToggle={onToggle}
                onSelect={onSelect}
              />
            )}
          </div>
        );
      })}
      {files.map((file) => {
        const name = file.path.slice(file.path.lastIndexOf('/') + 1);
        const Icon = IMAGE_EXTENSIONS.test(name) ? ImageIcon : FileText;
        return (
          <button
            type="button"
            key={file.path}
            title={file.path}
            style={{ paddingLeft: `${depth * 12 + 28}px` }}
            aria-current={file.path === selectedPath ? 'true' : undefined}
            onClick={() => onSelect(file.path)}
            className="flex w-full cursor-pointer items-center gap-2 rounded-md py-1 pr-2 text-left text-sm hover:bg-[var(--hub-surface-hover)] aria-[current=true]:bg-[var(--hub-accent-soft)] aria-[current=true]:font-semibold"
          >
            <Icon size={14} className="shrink-0 text-[var(--hub-ink-3)]" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">{name}</span>
            <span className="shrink-0 text-xs font-normal text-[var(--hub-ink-3)]">
              {formatBytes(file.size)}
            </span>
          </button>
        );
      })}
    </>
  );
}

export default function WikiFileBrowser({
  files,
  selectedPath,
  revision,
  onSelect,
}: {
  files: WikiFileEntry[];
  selectedPath?: string;
  revision: number;
  onSelect: (path: string) => void;
}) {
  const { t } = useTranslation();
  const [filter, setFilter] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [result, setResult] = useState<{ key: string; response: ApiResponse<WikiFilePreview> }>();
  const markdownRef = useRef<HTMLDivElement>(null);

  const selected = files.find((file) => file.path === selectedPath);
  const requestKey = selected ? JSON.stringify([selected.path, revision]) : undefined;
  const response = requestKey && result?.key === requestKey ? result.response : undefined;
  const preview = response?.success ? response.data : undefined;

  useEffect(() => {
    if (!selected || !requestKey) return;
    let active = true;
    void apiGet<ApiResponse<WikiFilePreview>>(fileEndpoint(selected.path)).then((response) => {
      if (active) setResult({ key: requestKey, response });
    });
    return () => {
      active = false;
    };
  }, [selected, requestKey]);

  const visibleFiles = useMemo(() => {
    const query = filter.trim().toLocaleLowerCase();
    return query ? files.filter((file) => file.path.toLocaleLowerCase().includes(query)) : files;
  }, [files, filter]);
  const tree = useMemo(() => buildTree(visibleFiles), [visibleFiles]);

  const markdown = useMemo(() => {
    if (preview?.kind !== 'text' || !selected || !MARKDOWN_EXTENSIONS.test(selected.path)) return;
    const match = preview.text.match(FRONTMATTER);
    return {
      frontmatter: match?.[1],
      html: micromark(match ? preview.text.slice(match[0].length) : preview.text),
    };
  }, [preview, selected]);

  useEffect(() => {
    const container = markdownRef.current;
    if (!container || !markdown || !selected) return;
    let active = true;
    for (const image of Array.from(container.querySelectorAll('img'))) {
      const src = image.getAttribute('src') ?? '';
      image.removeAttribute('src');
      image.classList.add('max-w-full', 'rounded-md');
      const target = /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(src)
        ? undefined
        : resolveRelative(selected.path, src);
      if (!target) continue;
      void apiGet<ApiResponse<WikiFilePreview>>(fileEndpoint(target)).then((response) => {
        if (active && response.success && response.data?.kind === 'image') {
          image.src = `data:${response.data.mimeType};base64,${response.data.base64}`;
        }
      });
    }
    return () => {
      active = false;
    };
  }, [markdown, selected]);

  const download = async (path: string) => {
    const response = await fetchWithInterceptors(
      getApiUrl(`/wiki/download?${new URLSearchParams({ path })}`),
    );
    if (!response.ok) return;
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement('a');
    link.href = url;
    link.download = path.slice(path.lastIndexOf('/') + 1);
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const toggle = (path: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  return (
    <div className="grid grid-cols-1 items-start gap-3 md:grid-cols-[minmax(0,1fr)_320px]">
      <nav
        className="hub-card min-w-0 overflow-hidden md:sticky md:top-4 md:order-2"
        aria-label={t('wiki.files')}
      >
        <div className="hub-border-b hub-bg-2 px-3 py-2">
          <input
            type="search"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder={t('wiki.filter')}
            aria-label={t('wiki.filter')}
            className="w-full rounded-md border border-[var(--hub-line)] bg-[var(--hub-surface)] px-2 py-1 text-sm"
          />
        </div>
        <div className="max-h-60 overflow-auto p-2 md:max-h-[calc(100vh-14rem)]">
          {visibleFiles.length === 0 ? (
            <p className="hub-sub px-2 py-1">{t('wiki.empty')}</p>
          ) : (
            <FolderView
              node={tree}
              depth={0}
              filter={filter.trim()}
              selectedPath={selectedPath}
              collapsed={collapsed}
              onToggle={toggle}
              onSelect={onSelect}
            />
          )}
        </div>
      </nav>
      <section
        className="hub-card min-w-0 overflow-hidden md:order-1"
        aria-labelledby="wiki-file-heading"
        aria-busy={Boolean(selected) && !response}
      >
        {!selected ? (
          <p className="hub-sub p-6">{t('wiki.selectFile')}</p>
        ) : (
          <>
            <div className="hub-border-b hub-bg-2 flex flex-wrap items-center gap-2 px-4 py-3">
              <h2
                id="wiki-file-heading"
                className="hub-mono min-w-0 flex-1 break-all text-sm font-semibold"
              >
                {selected.path}
              </h2>
              <span className="text-xs text-[var(--hub-ink-3)]">
                {formatBytes(selected.size)} · {new Date(selected.modifiedAt).toLocaleString()}
              </span>
              <button
                type="button"
                onClick={() => void download(selected.path)}
                className="hub-btn ghost sm"
                title={t('wiki.download')}
              >
                <Download size={14} aria-hidden="true" />
                {t('wiki.download')}
              </button>
            </div>
            <div className="min-h-60 overflow-auto p-4 sm:p-8 md:max-h-[calc(100vh-14rem)]">
              {!response && (
                <p className="hub-sub" role="status">
                  {t('app.loading')}
                </p>
              )}
              {response && !preview && (
                <p role="alert" className="text-[var(--hub-err)]">
                  {response.message || t('wiki.requestFailed')}
                </p>
              )}
              {preview?.kind === 'image' && (
                <img
                  className="mx-auto max-h-[60vh] max-w-full object-contain"
                  src={`data:${preview.mimeType};base64,${preview.base64}`}
                  alt={selected.path}
                />
              )}
              {preview?.kind === 'binary' && <p className="hub-sub">{t('wiki.binaryPreview')}</p>}
              {preview?.kind === 'too-large' && <p className="hub-sub">{t('wiki.largePreview')}</p>}
              {preview?.kind === 'text' &&
                (markdown === undefined ? (
                  <pre className="hub-mono w-full whitespace-pre-wrap break-all text-sm leading-relaxed">
                    {preview.text}
                  </pre>
                ) : (
                  <>
                    {markdown.frontmatter && (
                      <details className="mb-6 rounded-md border border-[var(--hub-line)]" open>
                        <summary className="cursor-pointer px-3 py-2 text-xs font-semibold text-[var(--hub-ink-2)]">
                          {t('wiki.frontmatter')}
                        </summary>
                        <pre className="hub-mono whitespace-pre-wrap break-all px-3 pb-3 text-xs leading-relaxed">
                          {markdown.frontmatter}
                        </pre>
                      </details>
                    )}
                    <div
                      ref={markdownRef}
                      className="skill-markdown"
                      dangerouslySetInnerHTML={{ __html: markdown.html }}
                      onClick={(event) => {
                        const href = (event.target as Element).closest('a')?.getAttribute('href');
                        if (href == null || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href)) return;
                        event.preventDefault();
                        const target = resolveRelative(selected.path, href);
                        if (target && files.some((file) => file.path === target)) onSelect(target);
                      }}
                    />
                  </>
                ))}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
