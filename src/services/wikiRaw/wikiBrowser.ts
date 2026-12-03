import fs from 'fs';
import path from 'path';
import type { WikiFileEntry, WikiFilePreview, WikiTree } from '../../types/wiki.js';

export const WIKI_TREE_LIMIT = 20000;
export const WIKI_TEXT_PREVIEW_LIMIT = 2 * 1024 * 1024;
export const WIKI_IMAGE_PREVIEW_LIMIT = 10 * 1024 * 1024;

const TEXT_EXTENSIONS = new Set([
  '.md',
  '.markdown',
  '.txt',
  '.json',
  '.csv',
  '.log',
  '.yaml',
  '.yml',
  '.sql',
]);

const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

export class WikiPathError extends Error {}

export const listWikiTree = (root: string): WikiTree => {
  const files: WikiFileEntry[] = [];
  let truncated = false;
  const walk = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (error: any) {
      if (error?.code === 'ENOENT' && dir === root) return;
      throw error;
    }
    for (const entry of entries) {
      if (files.length >= WIKI_TREE_LIMIT) {
        truncated = true;
        return;
      }
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(absolute);
      } else if (entry.isFile() && !entry.name.endsWith('.tmp')) {
        const stat = fs.statSync(absolute);
        files.push({
          path: path.relative(root, absolute).split(path.sep).join('/'),
          size: stat.size,
          modifiedAt: stat.mtime.toISOString(),
        });
      }
    }
  };
  walk(root);
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { root, files, truncated };
};

export const resolveWikiPath = (root: string, relPath: string): string => {
  if (!relPath || relPath.includes('\0') || path.isAbsolute(relPath)) {
    throw new WikiPathError('Invalid wiki path');
  }
  const realRoot = fs.realpathSync(root);
  let real: string;
  try {
    real = fs.realpathSync(path.resolve(realRoot, relPath));
  } catch (error: any) {
    if (error?.code === 'ENOENT') throw new WikiPathError('Wiki file not found');
    throw error;
  }
  if (!real.startsWith(`${realRoot}${path.sep}`)) {
    throw new WikiPathError('Invalid wiki path');
  }
  return real;
};

export const readWikiFile = (root: string, relPath: string): WikiFilePreview => {
  const absolute = resolveWikiPath(root, relPath);
  const stat = fs.statSync(absolute);
  if (!stat.isFile()) throw new WikiPathError('Wiki file not found');
  const meta = { size: stat.size, modifiedAt: stat.mtime.toISOString() };
  const ext = path.extname(absolute).toLowerCase();
  const imageType = IMAGE_TYPES[ext];
  if (imageType) {
    if (stat.size > WIKI_IMAGE_PREVIEW_LIMIT) return { kind: 'too-large', ...meta };
    return {
      kind: 'image',
      mimeType: imageType,
      base64: fs.readFileSync(absolute).toString('base64'),
      ...meta,
    };
  }
  if (TEXT_EXTENSIONS.has(ext)) {
    if (stat.size > WIKI_TEXT_PREVIEW_LIMIT) return { kind: 'too-large', ...meta };
    return { kind: 'text', text: fs.readFileSync(absolute, 'utf8'), ...meta };
  }
  return { kind: 'binary', ...meta };
};
