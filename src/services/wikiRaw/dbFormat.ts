export interface DbColumn {
  name: string;
  type: string;
  nullable: boolean;
  default?: string;
  extra?: string;
  comment?: string;
}

export interface DbIndex {
  name: string;
  columns: string[];
  unique: boolean;
  primary: boolean;
  method?: string;
  predicate?: string;
}

export interface DbConstraint {
  name: string;
  definition: string;
}

export interface DbTable {
  name: string;
  kind: string;
  comment?: string;
  columns: DbColumn[];
  indexes: DbIndex[];
  constraints: DbConstraint[];
}

export interface MongoField {
  path: string;
  types: string[];
}

export interface MongoIndex {
  name: string;
  keys: Array<[string, string]>;
  options: string[];
}

export interface RedisPattern {
  pattern: string;
  count: number;
  sample: string;
  type?: string;
}

export interface ConnectionInfo {
  id: string;
  name: string;
  dbms: string;
  host: string;
  port?: string;
  version?: string;
  env?: string;
  note?: string;
}

const MAX_DEFAULT_LENGTH = 80;

export const parseCsv = (text: string): string[][] => {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
      } else {
        cell += ch;
      }
      i++;
      continue;
    }
    if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
    i++;
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
};

export const csvRecords = (text: string): Array<Record<string, string>> => {
  const [header, ...rows] = parseCsv(text);
  if (!header) return [];
  return rows.map((cells) =>
    Object.fromEntries(header.map((name, index) => [name, cells[index] ?? ''])),
  );
};

const isNullCell = (value: string | undefined): boolean =>
  value === undefined || value === '' || /^(?:null|<null>)$/i.test(value.trim());

export const jsonCell = <T>(value: string | undefined, fallback: T): T => {
  if (isNullCell(value)) return fallback;
  try {
    const parsed = JSON.parse(value as string);
    return parsed === null ? fallback : (parsed as T);
  } catch {
    return fallback;
  }
};

export const textCell = (value: string | undefined): string | undefined =>
  isNullCell(value) ? undefined : (value as string).trim() || undefined;

export const parseJdbcUrl = (url: string): { host: string; port?: string } => {
  const match = url.match(/\/\/(?:[^@/]*@)?(\[[^\]]+\]|[^/:?;,]+)(?::(\d+))?/);
  return match ? { host: match[1], port: match[2] } : { host: url };
};

export const safeName = (value: string): string =>
  value.replace(/[^\w.\-@]+/g, '_').replace(/^\.+/, '_') || '_';

export const connectionSlug = (dbms: string, host: string, port?: string): string =>
  safeName([dbms.toLowerCase(), host, port].filter(Boolean).join('-'));

export const parseDbVersion = (connectionInfo: string): string | undefined =>
  connectionInfo.match(/DBMS:\s*([^\r\n]+)/)?.[1]?.trim();

export const indexPredicate = (definition: string): string | undefined =>
  definition.match(/\)\s+WHERE\s+(.+)$/i)?.[1]?.trim();

export const shortIndexMethod = (definition: string): string | undefined =>
  definition.match(/\bUSING\s+(.+)$/i)?.[1]?.trim();

const truncate = (value: string, max: number): string =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;

const oneLine = (value: string): string => value.replace(/\s+/g, ' ').trim();

const DYNAMIC_SEGMENT =
  /^(?:\d+|[0-9a-f]{24}|[0-9a-f]{16,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export const collapseMongoFields = (fields: MongoField[]): MongoField[] => {
  const merged = new Map<string, Set<string>>();
  for (const field of fields) {
    const path = field.path
      .split('.')
      .map((segment) => (DYNAMIC_SEGMENT.test(segment) ? '{key}' : segment))
      .join('.');
    const types = merged.get(path) ?? new Set<string>();
    for (const type of field.types) types.add(type);
    merged.set(path, types);
  }
  return Array.from(merged.entries())
    .map(([path, types]) => ({ path, types: Array.from(types).sort() }))
    .sort((a, b) => a.path.localeCompare(b.path));
};

export const parseDataGripFields = (definition: string): MongoField[] => {
  const fields: MongoField[] = [];
  let inColumns = false;
  for (const line of definition.split('\n')) {
    const section = line.match(/^\s*\+\s+(\w+)/);
    if (section) {
      inColumns = section[1] === 'columns';
      continue;
    }
    if (!inColumns) continue;
    const match = line.match(/^\s+(\S.*?):\s+(\S.*)$/);
    if (match) fields.push({ path: match[1], types: [match[2].trim()] });
  }
  return collapseMongoFields(fields);
};

export const parseMongoIndexes = (raw: unknown): MongoIndex[] => {
  if (!Array.isArray(raw)) return [];
  const indexes: MongoIndex[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || typeof item.name !== 'string') continue;
    if (item.name === '_id_') continue;
    const keys = Object.entries((item.key ?? {}) as Record<string, unknown>).map(
      ([field, order]) => [field, String(order)] as [string, string],
    );
    const options: string[] = [];
    if (item.unique) options.push('unique');
    if (item.sparse) options.push('sparse');
    if (typeof item.expireAfterSeconds === 'number') {
      options.push(`ttl ${item.expireAfterSeconds}s`);
    }
    if (item.partialFilterExpression) {
      options.push(`partial ${JSON.stringify(item.partialFilterExpression)}`);
    }
    if (item.collation?.locale) options.push(`collation ${item.collation.locale}`);
    indexes.push({ name: item.name, keys, options });
  }
  return indexes.sort((a, b) => a.name.localeCompare(b.name));
};

export const parseRedisKeyList = (value: string): string[] => {
  const keys: string[] = [];
  const pattern = /'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(value))) {
    keys.push((match[1] ?? match[2]).replace(/\\(.)/g, '$1'));
  }
  return keys;
};

export const parseKeyspace = (
  info: string,
): Array<{ db: number; keys: number; expires: number }> => {
  const result: Array<{ db: number; keys: number; expires: number }> = [];
  for (const match of info.matchAll(/db(\d+):keys=(\d+),expires=(\d+)/g)) {
    result.push({ db: Number(match[1]), keys: Number(match[2]), expires: Number(match[3]) });
  }
  return result;
};

const REDIS_SEGMENT_RULES: Array<[RegExp, string]> = [
  [/[\s'"{}[\],]/, '{value}'],
  [/^\d+$/, '{n}'],
  [/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, '{uuid}'],
  [/^[0-9a-f]{16,}$/i, '{hash}'],
  [/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i, '{email}'],
  [/^(?=.*\d)[A-Za-z0-9_\-=+/.]{20,}$/, '{id}'],
];

export const normalizeRedisSegment = (segment: string): string => {
  for (const [rule, replacement] of REDIS_SEGMENT_RULES) {
    if (rule.test(segment)) return replacement;
  }
  return segment;
};

const splitRedisKey = (key: string): string[] => key.split(/(::|:)/);

interface TrieNode {
  children: Map<string, TrieNode>;
  count: number;
  sample?: string;
}

const newNode = (): TrieNode => ({ children: new Map(), count: 0 });

const mergeInto = (target: TrieNode, source: TrieNode): void => {
  target.count += source.count;
  target.sample ??= source.sample;
  for (const [segment, child] of source.children) {
    const existing = target.children.get(segment);
    if (existing) mergeInto(existing, child);
    else target.children.set(segment, child);
  }
};

const collapseTrie = (node: TrieNode, maxDistinct: number, wildcard: string): void => {
  const values = Array.from(node.children.entries()).filter(([segment]) => !/^::?$/.test(segment));
  if (values.length > maxDistinct) {
    const merged = newNode();
    for (const [segment, child] of values) {
      node.children.delete(segment);
      mergeInto(merged, child);
    }
    const existing = node.children.get(wildcard);
    if (existing) mergeInto(existing, merged);
    else node.children.set(wildcard, merged);
  }
  for (const child of node.children.values()) collapseTrie(child, maxDistinct, wildcard);
};

export const redisPatterns = (keys: string[], maxDistinct: number): RedisPattern[] => {
  const root = newNode();
  for (const key of keys) {
    let node = root;
    for (const segment of splitRedisKey(key).map((part) =>
      /^::?$/.test(part) ? part : normalizeRedisSegment(part),
    )) {
      let child = node.children.get(segment);
      if (!child) {
        child = newNode();
        node.children.set(segment, child);
      }
      node = child;
    }
    node.count++;
    node.sample ??= key;
  }
  collapseTrie(root, maxDistinct, '{*}');
  const patterns: RedisPattern[] = [];
  const walk = (node: TrieNode, prefix: string): void => {
    if (node.count > 0) {
      patterns.push({ pattern: prefix, count: node.count, sample: node.sample as string });
    }
    for (const [segment, child] of node.children) walk(child, prefix + segment);
  };
  walk(root, '');
  return patterns.sort((a, b) => b.count - a.count || a.pattern.localeCompare(b.pattern));
};

const connectionLine = (conn: ConnectionInfo): string =>
  `${conn.name} (${conn.dbms} ${conn.host}${conn.port ? `:${conn.port}` : ''})`;

const columnLine = (column: DbColumn): string => {
  const parts = [`\`${column.name}\` ${column.type}`];
  if (!column.nullable) parts.push('NOT NULL');
  if (column.default !== undefined) {
    parts.push(`default ${truncate(oneLine(column.default), MAX_DEFAULT_LENGTH)}`);
  }
  if (column.extra) parts.push(column.extra);
  const line = `- ${parts.join(', ')}`;
  return column.comment ? `${line} — ${oneLine(column.comment)}` : line;
};

export const renderRelationalTable = (
  conn: ConnectionInfo,
  database: string,
  schema: string | undefined,
  table: DbTable,
): string => {
  const qualified = [database, schema, table.name].filter(Boolean).join('.');
  const lines = [
    `# ${qualified}`,
    '',
    `${conn.dbms} ${table.kind}. Bağlantı: ${connectionLine(conn)}. Database: ${database}${schema ? `, schema: ${schema}` : ''}.`,
  ];
  if (table.comment) lines.push('', `Açıklama: ${oneLine(table.comment)}`);
  lines.push('', '## Kolonlar', '', ...table.columns.map(columnLine));
  const primary = table.indexes.find((index) => index.primary);
  if (primary)
    lines.push('', '## Primary key', '', primary.columns.map((c) => `\`${c}\``).join(', '));
  const secondary = table.indexes.filter((index) => !index.primary);
  if (secondary.length > 0) {
    lines.push('', "## Index'ler", '');
    for (const index of secondary) {
      const flags = [
        index.unique ? 'unique' : undefined,
        index.method,
        index.predicate ? `where ${oneLine(index.predicate)}` : undefined,
      ]
        .filter(Boolean)
        .join(', ');
      lines.push(`- \`${index.name}\` (${index.columns.join(', ')})${flags ? ` ${flags}` : ''}`);
    }
  }
  if (table.constraints.length > 0) {
    lines.push('', "## Constraint'ler", '');
    for (const constraint of table.constraints) {
      lines.push(`- \`${constraint.name}\` ${oneLine(constraint.definition)}`);
    }
  }
  return `${lines.join('\n')}\n`;
};

export const renderMongoCollection = (
  conn: ConnectionInfo,
  database: string,
  collection: string,
  fields: MongoField[] | undefined,
  indexes: MongoIndex[],
  maxFields: number,
): string => {
  const lines = [
    `# ${database}.${collection}`,
    '',
    `MongoDB collection. Bağlantı: ${connectionLine(conn)}. Database: ${database}.`,
    '',
    '## Alanlar',
    '',
  ];
  if (!fields) {
    lines.push('Alan bilgisi alınamadı (DataGrip introspection yok).');
  } else if (fields.length === 0) {
    lines.push('Alan bilgisi yok (collection boş olabilir).');
  } else {
    for (const field of fields.slice(0, maxFields)) {
      lines.push(`- \`${field.path}\` ${field.types.join(' | ')}`);
    }
    if (fields.length > maxFields) lines.push(`- … ${fields.length - maxFields} alan daha`);
  }
  if (indexes.length > 0) {
    lines.push('', "## Index'ler", '');
    for (const index of indexes) {
      const keys = index.keys.map(([field, order]) => `${field} ${order}`).join(', ');
      lines.push(
        `- \`${index.name}\` (${keys})${index.options.length ? ` ${index.options.join(', ')}` : ''}`,
      );
    }
  }
  return `${lines.join('\n')}\n`;
};

export const renderRedisDb = (
  conn: ConnectionInfo,
  db: number,
  totals: { keys: number; expires: number },
  sampled: number,
  patterns: RedisPattern[],
  maxPatterns: number,
): string => {
  const lines = [
    `# Redis db${db}`,
    '',
    `Redis database. Bağlantı: ${connectionLine(conn)}.`,
    '',
    `Toplam ${totals.keys} key, ${totals.expires} tanesinde TTL var. Pattern'ler ${sampled} key'lik SCAN örneğinden çıkarıldı; sayılar örnektekidir. Value'lar okunmadı.`,
    '',
    "## Key pattern'leri",
    '',
  ];
  for (const pattern of patterns.slice(0, maxPatterns)) {
    lines.push(
      `- \`${pattern.pattern}\`${pattern.type ? ` ${pattern.type}` : ''}, ${pattern.count} key`,
    );
  }
  if (patterns.length > maxPatterns)
    lines.push(`- … ${patterns.length - maxPatterns} pattern daha`);
  return `${lines.join('\n')}\n`;
};

export interface IndexEntry {
  name: string;
  kind: string;
  detail?: string;
}

export const renderDatabaseIndex = (
  conn: ConnectionInfo,
  database: string,
  entries: IndexEntry[],
): string => {
  const lines = [
    `# ${database}`,
    '',
    `${conn.dbms} database. Bağlantı: ${connectionLine(conn)}. ${entries.length} nesne.`,
    '',
  ];
  for (const entry of entries) {
    lines.push(
      `- \`${entry.name}\` ${entry.kind}${entry.detail ? ` — ${oneLine(entry.detail)}` : ''}`,
    );
  }
  return `${lines.join('\n')}\n`;
};

export const renderConnection = (
  conn: ConnectionInfo,
  databases: IndexEntry[],
  problem?: string,
): string => {
  const lines = [
    `# ${conn.name}`,
    '',
    `${conn.dbms} bağlantısı, DataGrip'te "${conn.name}" adıyla kayıtlı.`,
    '',
  ];
  lines.push(`- Host: ${conn.host}${conn.port ? `:${conn.port}` : ''}`);
  if (conn.version) lines.push(`- Sürüm: ${conn.version}`);
  if (conn.env) lines.push(`- Ortam: ${conn.env}`);
  if (conn.note) lines.push(`- Not: ${oneLine(conn.note)}`);
  if (problem) lines.push('', `Not: ${problem}`);
  if (databases.length > 0) {
    lines.push('', "## Database'ler", '');
    for (const entry of databases) {
      lines.push(`- \`${entry.name}\` ${entry.kind}${entry.detail ? ` — ${entry.detail}` : ''}`);
    }
  }
  return `${lines.join('\n')}\n`;
};
