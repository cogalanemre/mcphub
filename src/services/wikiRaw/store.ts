import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export interface ManifestEntry {
  source: string;
  hash: string;
  updatedAt: string;
  deleted: boolean;
}

export interface Manifest {
  version: 1;
  files: Record<string, ManifestEntry>;
}

export type FrontmatterValue = string | number | boolean | string[] | null | undefined;

export interface RawDocument {
  relPath: string;
  source: string;
  frontmatter: Record<string, FrontmatterValue>;
  body: string;
}

export type WriteOutcome = 'added' | 'updated' | 'unchanged';

export interface RunChanges {
  added: string[];
  updated: string[];
  deleted: string[];
  warnings: string[];
}

export const emptyChanges = (): RunChanges => ({
  added: [],
  updated: [],
  deleted: [],
  warnings: [],
});

const MANIFEST_FILE = '_manifest.json';
const LOG_FILE = 'log.md';
const STATE_DIR = '.state';

const yamlString = (value: string): string =>
  /^[\w][\w .:/+–-]*$/.test(value) &&
  !/:\s|\s$/.test(value) &&
  (/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !/^(?:true|false|null|yes|no|on|off|~|[-+]?\d[\d.eE+-]*)$/i.test(value))
    ? value
    : JSON.stringify(value);

const yamlValue = (value: Exclude<FrontmatterValue, undefined>): string => {
  if (value === null) return 'null';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return yamlString(value as string);
};

export const renderFrontmatter = (fields: Record<string, FrontmatterValue>): string => {
  const lines = ['---'];
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      if (value.length === 0) {
        lines.push(`${key}: []`);
      } else {
        lines.push(`${key}:`);
        for (const item of value) lines.push(`  - ${yamlString(item)}`);
      }
    } else {
      lines.push(`${key}: ${yamlValue(value)}`);
    }
  }
  lines.push('---');
  return lines.join('\n');
};

export const sha256 = (value: string | Buffer): string =>
  crypto.createHash('sha256').update(value).digest('hex');

const contentHash = (doc: RawDocument): string =>
  `sha256:${sha256(`${renderFrontmatter(doc.frontmatter)}\n${doc.body}`)}`;

export const writeFileAtomic = (filePath: string, data: string | Buffer): void => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, filePath);
};

export class RawStore {
  readonly root: string;
  private manifest: Manifest;

  constructor(root: string) {
    this.root = root;
    fs.mkdirSync(root, { recursive: true });
    this.manifest = this.readJson<Manifest>(path.join(root, MANIFEST_FILE)) ?? {
      version: 1,
      files: {},
    };
  }

  private readJson<T>(filePath: string): T | null {
    try {
      return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
    } catch (error: any) {
      if (error?.code === 'ENOENT') return null;
      throw error;
    }
  }

  absolute(relPath: string): string {
    const resolved = path.resolve(this.root, relPath);
    if (resolved !== this.root && !resolved.startsWith(`${this.root}${path.sep}`)) {
      throw new Error(`Path escapes raw output directory: ${relPath}`);
    }
    return resolved;
  }

  exists(relPath: string): boolean {
    return fs.existsSync(this.absolute(relPath));
  }

  entry(relPath: string): ManifestEntry | undefined {
    return this.manifest.files[relPath];
  }

  readData<T>(relPath: string): T | null {
    return this.readJson<T>(this.absolute(relPath));
  }

  writeData(relPath: string, data: unknown): void {
    writeFileAtomic(this.absolute(relPath), `${JSON.stringify(data, null, 2)}\n`);
  }

  readState<T>(name: string): T | null {
    return this.readJson<T>(path.join(this.root, STATE_DIR, `${name}.json`));
  }

  writeState(name: string, state: unknown): void {
    writeFileAtomic(
      path.join(this.root, STATE_DIR, `${name}.json`),
      `${JSON.stringify(state, null, 2)}\n`,
    );
  }

  writeDocument(doc: RawDocument, now: Date): WriteOutcome {
    const hash = contentHash(doc);
    const previous = this.manifest.files[doc.relPath];
    if (previous && previous.hash === hash && !previous.deleted && this.exists(doc.relPath)) {
      return 'unchanged';
    }
    const frontmatter = renderFrontmatter({ ...doc.frontmatter, content_hash: hash });
    writeFileAtomic(this.absolute(doc.relPath), `${frontmatter}\n${doc.body}`);
    this.manifest.files[doc.relPath] = {
      source: doc.source,
      hash,
      updatedAt: now.toISOString(),
      deleted: false,
    };
    return previous ? 'updated' : 'added';
  }

  markDeleted(relPath: string, now: Date, deletedAtText: string = now.toISOString()): boolean {
    const previous = this.manifest.files[relPath];
    if (!previous || previous.deleted) return false;
    const filePath = this.absolute(relPath);
    let content: string;
    try {
      content = fs.readFileSync(filePath, 'utf8');
    } catch (error: any) {
      if (error?.code !== 'ENOENT') throw error;
      delete this.manifest.files[relPath];
      return false;
    }
    const end = content.startsWith('---\n') ? content.indexOf('\n---', 4) : -1;
    if (end < 0) return false;
    const frontmatter = content
      .slice(4, end)
      .split('\n')
      .filter((line) => !/^(deleted|deleted_at|content_hash):/.test(line));
    const body = content.slice(end + 4).replace(/^\n+/, '');
    const deletedAt = renderFrontmatter({ deleted_at: deletedAtText }).split('\n')[1].slice(12);
    const hashInput = `---\n${frontmatter.join('\n')}\ndeleted: true\ndeleted_at: ${deletedAt}\n---\n${body}`;
    const hash = `sha256:${sha256(hashInput)}`;
    const updated = [
      '---',
      ...frontmatter,
      `content_hash: ${hash}`,
      'deleted: true',
      `deleted_at: ${deletedAt}`,
      '---',
      body,
    ].join('\n');
    writeFileAtomic(filePath, updated);
    this.manifest.files[relPath] = {
      ...previous,
      hash,
      updatedAt: now.toISOString(),
      deleted: true,
    };
    return true;
  }

  writeAsset(relPath: string, data: Buffer): void {
    writeFileAtomic(this.absolute(relPath), data);
  }

  saveManifest(): void {
    writeFileAtomic(
      path.join(this.root, MANIFEST_FILE),
      `${JSON.stringify(this.manifest, null, 2)}\n`,
    );
  }

  appendLog(source: string, changes: RunChanges, now: Date): void {
    const total =
      changes.added.length +
      changes.updated.length +
      changes.deleted.length +
      changes.warnings.length;
    if (total === 0) return;
    const lines = [
      `## [${now.toISOString()}] ${source} sync | added ${changes.added.length}, updated ${changes.updated.length}, deleted ${changes.deleted.length}, warnings ${changes.warnings.length}`,
      '',
      ...changes.added.map((item) => `- added: ${item}`),
      ...changes.updated.map((item) => `- updated: ${item}`),
      ...changes.deleted.map((item) => `- deleted: ${item}`),
      ...changes.warnings.map((item) => `- warning: ${item}`),
      '',
      '',
    ];
    const logPath = path.join(this.root, LOG_FILE);
    if (!fs.existsSync(logPath)) {
      fs.writeFileSync(logPath, '# Raw sync log\n\n');
    }
    fs.appendFileSync(logPath, lines.join('\n'));
  }
}
