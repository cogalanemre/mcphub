import { WikiRawDbConfig } from './config.js';
import {
  ConnectionInfo,
  DbColumn,
  DbConstraint,
  DbIndex,
  DbTable,
  IndexEntry,
  MongoField,
  connectionSlug,
  csvRecords,
  jsonCell,
  parseDataGripFields,
  parseDbVersion,
  parseJdbcUrl,
  parseKeyspace,
  parseMongoIndexes,
  parseRedisKeyList,
  redisPatterns,
  renderConnection,
  renderDatabaseIndex,
  renderMongoCollection,
  renderRedisDb,
  renderRelationalTable,
  safeName,
  indexPredicate,
  shortIndexMethod,
  textCell,
} from './dbFormat.js';
import { getToolText } from './slackParser.js';
import { FrontmatterValue, RawStore, RunChanges, emptyChanges } from './store.js';

export type ToolCaller = (tool: string, args: Record<string, unknown>) => Promise<any>;

export interface DbCollectorDeps {
  callTool: ToolCaller;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
}

interface DataGripConnection {
  id: string;
  name: string;
  dbms: string;
  jdbcUrl: string;
}

interface DataGripSchema {
  databaseName: string;
  schemaName: string;
  isIntrospected: boolean;
}

interface DbState {
  version: 1;
  units: Record<string, string[]>;
}

type Dbms = 'mysql' | 'postgresql' | 'mongodb' | 'redis';

const DB_ROOT = 'db';

const SYSTEM_DATABASES: Record<Dbms, RegExp> = {
  mysql: /^(?:mysql|information_schema|performance_schema|sys)$/i,
  postgresql: /^(?:template0|template1)$/i,
  mongodb: /^(?:admin|local|config)$/i,
  redis: /^$/,
};

const SYSTEM_PG_SCHEMA =
  /^(?:information_schema|pg_catalog|pg_toast|pg_temp_\d+|pg_toast_temp_\d+)$/i;

const SYSTEM_MONGO_COLLECTION = /^system\./;

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const quote = (value: string): string => `'${value.replace(/'/g, "''")}'`;

const jsString = (value: string): string => JSON.stringify(value);

const dbmsKind = (dbms: string): Dbms | undefined => {
  const value = dbms.toLowerCase();
  if (value.includes('mysql') || value.includes('mariadb')) return 'mysql';
  if (value.includes('postgres')) return 'postgresql';
  if (value.includes('mongo')) return 'mongodb';
  if (value.includes('redis')) return 'redis';
  return undefined;
};

const mysqlTablesQuery = (schema: string, limit: number, offset: number): string => `SELECT
    t.TABLE_NAME AS name,
    t.TABLE_TYPE AS kind,
    t.TABLE_COMMENT AS comment,
    (SELECT JSON_ARRAYAGG(JSON_OBJECT('n', c.COLUMN_NAME, 't', c.COLUMN_TYPE, 'null', c.IS_NULLABLE, 'd', c.COLUMN_DEFAULT, 'x', c.EXTRA, 'c', c.COLUMN_COMMENT, 'p', c.ORDINAL_POSITION))
     FROM information_schema.COLUMNS c
     WHERE c.TABLE_SCHEMA = t.TABLE_SCHEMA AND c.TABLE_NAME = t.TABLE_NAME) AS cols,
    (SELECT JSON_ARRAYAGG(JSON_OBJECT('n', s.INDEX_NAME, 'col', s.COLUMN_NAME, 'seq', s.SEQ_IN_INDEX, 'u', 1 - s.NON_UNIQUE, 'type', s.INDEX_TYPE))
     FROM information_schema.STATISTICS s
     WHERE s.TABLE_SCHEMA = t.TABLE_SCHEMA AND s.TABLE_NAME = t.TABLE_NAME) AS idx,
    (SELECT JSON_ARRAYAGG(JSON_OBJECT('n', k.CONSTRAINT_NAME, 'col', k.COLUMN_NAME, 'rt', k.REFERENCED_TABLE_NAME, 'rs', k.REFERENCED_TABLE_SCHEMA, 'rc', k.REFERENCED_COLUMN_NAME, 'seq', k.ORDINAL_POSITION))
     FROM information_schema.KEY_COLUMN_USAGE k
     WHERE k.TABLE_SCHEMA = t.TABLE_SCHEMA AND k.TABLE_NAME = t.TABLE_NAME AND k.REFERENCED_TABLE_NAME IS NOT NULL) AS fks
FROM information_schema.TABLES t
WHERE t.TABLE_SCHEMA = ${quote(schema)}
    AND t.TABLE_TYPE IN ('BASE TABLE', 'VIEW')
ORDER BY t.TABLE_NAME
LIMIT ${limit} OFFSET ${offset}`;

const postgresTablesQuery = (schema: string, limit: number, offset: number): string => `SELECT
    c.relname AS name,
    CASE c.relkind WHEN 'v' THEN 'view' WHEN 'm' THEN 'materialized view' WHEN 'f' THEN 'foreign table' ELSE 'table' END AS kind,
    obj_description(c.oid, 'pg_class') AS comment,
    (SELECT json_agg(json_build_object('n', a.attname, 't', format_type(a.atttypid, a.atttypmod), 'nn', a.attnotnull, 'd', pg_get_expr(ad.adbin, ad.adrelid), 'c', col_description(c.oid, a.attnum)) ORDER BY a.attnum)
     FROM pg_attribute a
     LEFT JOIN pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
     WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped) AS cols,
    (SELECT json_agg(json_build_object('n', i.relname, 'def', pg_get_indexdef(x.indexrelid), 'u', x.indisunique, 'p', x.indisprimary, 'cols', (SELECT json_agg(pg_get_indexdef(x.indexrelid, k, true) ORDER BY k) FROM generate_series(1, x.indnkeyatts) k)) ORDER BY i.relname)
     FROM pg_index x
     JOIN pg_class i ON i.oid = x.indexrelid
     WHERE x.indrelid = c.oid) AS idx,
    (SELECT json_agg(json_build_object('n', k.conname, 'def', pg_get_constraintdef(k.oid)) ORDER BY k.conname)
     FROM pg_constraint k
     WHERE k.conrelid = c.oid AND k.contype IN ('f', 'c', 'x')) AS cons
FROM pg_class c
JOIN pg_namespace ns ON ns.oid = c.relnamespace
WHERE ns.nspname = ${quote(schema)}
    AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
    AND NOT c.relispartition
ORDER BY c.relname
LIMIT ${limit} OFFSET ${offset}`;

const MONGO_COLLECTIONS_QUERY =
  'JSON.stringify(db.getCollectionNames().filter(function(n){ return n.indexOf("system.") !== 0; }).map(function(n){ try { return {n: n, i: db.getCollection(n).getIndexes()}; } catch (e) { return {n: n, i: [], e: String(e)}; } }))';

const mysqlTable = (row: Record<string, string>): DbTable => {
  const columns = jsonCell<any[]>(row.cols, [])
    .sort((a, b) => Number(a.p) - Number(b.p))
    .map(
      (col): DbColumn => ({
        name: String(col.n),
        type: String(col.t),
        nullable: col.null !== 'NO',
        default: col.d === null || col.d === undefined ? undefined : String(col.d),
        extra:
          String(col.x ?? '')
            .replace(/\bDEFAULT_GENERATED\b/gi, '')
            .trim() || undefined,
        comment: textCell(col.c),
      }),
    );
  type IndexAcc = { cols: Array<[number, string]>; unique: boolean; type: string };
  const indexMap = new Map<string, IndexAcc>();
  for (const item of jsonCell<any[]>(row.idx, [])) {
    const entry: IndexAcc = indexMap.get(item.n) ?? {
      cols: [],
      unique: Number(item.u) === 1,
      type: String(item.type ?? ''),
    };
    entry.cols.push([Number(item.seq), String(item.col ?? '')]);
    indexMap.set(item.n, entry);
  }
  const indexes: DbIndex[] = Array.from(indexMap.entries())
    .map(([name, entry]) => ({
      name,
      columns: entry.cols.sort((a, b) => a[0] - b[0]).map(([, col]) => col),
      unique: entry.unique,
      primary: name === 'PRIMARY',
      method: entry.type && entry.type !== 'BTREE' ? entry.type.toLowerCase() : undefined,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const fkMap = new Map<
    string,
    Array<{ seq: number; col: string; rt: string; rs: string; rc: string }>
  >();
  for (const item of jsonCell<any[]>(row.fks, [])) {
    const list = fkMap.get(item.n) ?? [];
    list.push({ seq: Number(item.seq), col: item.col, rt: item.rt, rs: item.rs, rc: item.rc });
    fkMap.set(item.n, list);
  }
  const constraints: DbConstraint[] = Array.from(fkMap.entries())
    .map(([name, list]) => {
      list.sort((a, b) => a.seq - b.seq);
      const target = list[0].rs ? `${list[0].rs}.${list[0].rt}` : list[0].rt;
      return {
        name,
        definition: `FOREIGN KEY (${list.map((i) => i.col).join(', ')}) REFERENCES ${target}(${list.map((i) => i.rc).join(', ')})`,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  return {
    name: row.name,
    kind: row.kind === 'VIEW' ? 'view' : 'table',
    comment: row.kind === 'VIEW' ? undefined : textCell(row.comment),
    columns,
    indexes,
    constraints,
  };
};

const postgresTable = (row: Record<string, string>): DbTable => ({
  name: row.name,
  kind: row.kind,
  comment: textCell(row.comment),
  columns: jsonCell<any[]>(row.cols, []).map(
    (col): DbColumn => ({
      name: String(col.n),
      type: String(col.t),
      nullable: col.nn !== true,
      default: col.d === null || col.d === undefined ? undefined : String(col.d),
      comment: typeof col.c === 'string' ? textCell(col.c) : undefined,
    }),
  ),
  indexes: jsonCell<any[]>(row.idx, []).map(
    (item): DbIndex => ({
      name: String(item.n),
      columns: Array.isArray(item.cols) ? item.cols.map(String) : [],
      unique: item.u === true,
      primary: item.p === true,
      method: shortIndexMethod(String(item.def ?? ''))?.match(/^(\w+)/)?.[1],
      predicate: indexPredicate(String(item.def ?? '')),
    }),
  ),
  constraints: jsonCell<any[]>(row.cons, []).map((item) => ({
    name: String(item.n),
    definition: String(item.def),
  })),
});

export class DbCollector {
  private readonly config: WikiRawDbConfig;
  private readonly store: RawStore;
  private readonly callTool: ToolCaller;
  private readonly now: () => Date;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly excludeDatabases: RegExp[];
  private readonly excludeObjects: RegExp[];
  private state!: DbState;
  private changes!: RunChanges;
  private runAt!: Date;
  private claimed!: Map<string, string>;

  constructor(config: WikiRawDbConfig, store: RawStore, deps: DbCollectorDeps) {
    this.config = config;
    this.store = store;
    this.callTool = deps.callTool;
    this.now = deps.now ?? (() => new Date());
    this.sleep = deps.sleep ?? defaultSleep;
    this.excludeDatabases = config.excludeDatabases.map((pattern) => new RegExp(pattern, 'i'));
    this.excludeObjects = config.excludeObjects.map((pattern) => new RegExp(pattern, 'i'));
  }

  async run(): Promise<RunChanges> {
    this.runAt = this.now();
    this.changes = emptyChanges();
    this.claimed = new Map();
    this.state = this.store.readState<DbState>('db') ?? { version: 1, units: {} };

    const connections = await this.listConnections();
    const active = new Set<string>();
    for (const conn of connections) {
      active.add(conn.id);
      try {
        await this.syncConnection(conn);
      } catch (error) {
        this.warn(`connection ${conn.name} (${conn.id}) failed`, error);
      }
      this.persist();
    }
    for (const unit of Object.keys(this.state.units)) {
      if (!active.has(unit.split('|')[0])) this.retireUnit(unit);
    }
    this.persist();
    this.store.appendLog('db', this.changes, this.runAt);
    return this.changes;
  }

  private warn(message: string, error?: unknown): void {
    const detail =
      error === undefined ? '' : `: ${error instanceof Error ? error.message : String(error)}`;
    this.changes.warnings.push(`${message}${detail}`);
  }

  private persist(): void {
    this.store.writeState('db', this.state);
    this.store.saveManifest();
  }

  private async call(tool: string, args: Record<string, unknown>): Promise<any> {
    if (this.config.requestDelayMs > 0) await this.sleep(this.config.requestDelayMs);
    const result = await this.callTool(tool, { projectPath: this.config.projectPath, ...args });
    const text = getToolText(result);
    if (result?.isError) throw new Error(`${tool}: ${text || 'tool returned an error'}`);
    let payload: any;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new Error(`${tool}: unexpected response ${text.slice(0, 200)}`);
    }
    if (payload && typeof payload.errorMessage === 'string' && payload.errorMessage) {
      throw new Error(`${tool}: ${payload.errorMessage.split('\n')[0]}`);
    }
    return payload;
  }

  private async sql(
    connectionId: string,
    databaseName: string,
    schemaName: string,
    queryText: string,
  ): Promise<Array<Record<string, string>>> {
    const payload = await this.call('execute_sql_query', {
      connectionId,
      databaseName,
      schemaName,
      queryText,
    });
    return typeof payload.text === 'string' ? csvRecords(payload.text) : [];
  }

  private async listConnections(): Promise<DataGripConnection[]> {
    const payload = await this.call('list_database_connections', {});
    const all: DataGripConnection[] = Array.isArray(payload.connections) ? payload.connections : [];
    const include = new Set(this.config.connections);
    const exclude = new Set(this.config.excludeConnections);
    return all.filter(
      (conn) =>
        (include.size === 0 || include.has(conn.id)) &&
        !exclude.has(conn.id) &&
        dbmsKind(conn.dbms) !== undefined,
    );
  }

  private databaseExcluded(name: string): boolean {
    return this.excludeDatabases.some((pattern) => pattern.test(name));
  }

  private objectExcluded(database: string, name: string): boolean {
    return this.excludeObjects.some(
      (pattern) => pattern.test(name) || pattern.test(`${database}.${name}`),
    );
  }

  private frontmatter(
    conn: ConnectionInfo,
    fields: Record<string, FrontmatterValue>,
  ): Record<string, FrontmatterValue> {
    return {
      source: 'db',
      dbms: conn.dbms,
      connection: conn.name,
      connection_id: conn.id,
      host: conn.host,
      port: conn.port,
      env: conn.env,
      ...fields,
    };
  }

  private claim(relPath: string, owner: string): string {
    let candidate = relPath;
    for (let n = 2; ; n++) {
      const key = candidate.toLowerCase();
      const holder = this.claimed.get(key);
      if (holder === undefined || holder === owner) {
        this.claimed.set(key, owner);
        return candidate;
      }
      candidate = relPath.replace(/(\.md)?$/, `~${n}$1`);
    }
  }

  private write(
    wanted: string,
    frontmatter: Record<string, FrontmatterValue>,
    body: string,
  ): string {
    const relPath = this.claim(wanted, wanted);
    const outcome = this.store.writeDocument(
      { relPath, source: 'db', frontmatter, body },
      this.runAt,
    );
    if (outcome === 'added') this.changes.added.push(relPath);
    if (outcome === 'updated') this.changes.updated.push(relPath);
    return relPath;
  }

  private commitUnit(unit: string, files: string[]): void {
    const current = new Set(files);
    for (const file of this.state.units[unit] ?? []) {
      if (!current.has(file) && this.store.markDeleted(file, this.runAt)) {
        this.changes.deleted.push(file);
      }
    }
    this.state.units[unit] = Array.from(current).sort();
  }

  private retireUnit(unit: string): void {
    this.commitUnit(unit, []);
    delete this.state.units[unit];
  }

  private async syncConnection(conn: DataGripConnection): Promise<void> {
    const kind = dbmsKind(conn.dbms) as Dbms;
    const { host, port } = parseJdbcUrl(conn.jdbcUrl);
    const label = this.config.labels[conn.id] ?? {};
    const info: ConnectionInfo = {
      id: conn.id,
      name: conn.name,
      dbms: conn.dbms,
      host,
      port,
      env: label.env,
      note: label.note,
    };
    const test = await this.call('test_database_connection', { id: conn.id });
    if (test.hasProblems === 'YES') {
      this.warn(
        `connection ${conn.name} (${host}) unreachable, skipped: ${String(test.summary ?? '').trim()}`,
      );
      return;
    }
    info.version = parseDbVersion(String(test.connectionInfo ?? ''));
    const base = this.claim(`${DB_ROOT}/${connectionSlug(kind, host, port)}`, conn.id);

    let databases: IndexEntry[];
    let problem: string | undefined;
    if (kind === 'redis') {
      databases = await this.syncRedis(info, base);
    } else {
      const payload = await this.call('list_database_schemas', { connectionId: conn.id });
      const schemas: DataGripSchema[] = Array.isArray(payload.schemas) ? payload.schemas : [];
      if (schemas.length === 0) {
        problem = "DataGrip'te bu bağlantı için şema seçilmemiş ya da introspection yapılmamış.";
        this.warn(`connection ${conn.name} (${host}) has no schemas in DataGrip`);
      }
      if (kind === 'postgresql') databases = await this.syncPostgres(info, base, schemas);
      else if (kind === 'mysql') databases = await this.syncMysql(info, base, schemas);
      else databases = await this.syncMongo(info, base, schemas);
    }

    const connectionFile = this.write(
      `${base}/_connection.md`,
      this.frontmatter(info, { kind: 'connection', note: info.note }),
      renderConnection(info, databases, problem),
    );
    this.commitUnit(`${conn.id}|`, [connectionFile]);
  }

  private databaseNames(
    schemas: DataGripSchema[],
    kind: Dbms,
    field: 'databaseName' | 'schemaName',
  ): string[] {
    return Array.from(new Set(schemas.map((schema) => schema[field])))
      .filter((name) => name && !SYSTEM_DATABASES[kind].test(name) && !this.databaseExcluded(name))
      .sort();
  }

  private retireMissingDatabases(connectionId: string, databases: string[]): void {
    if (databases.length === 0) return;
    const present = new Set(databases.map((name) => `${connectionId}|${name}`));
    for (const unit of Object.keys(this.state.units)) {
      if (
        unit.startsWith(`${connectionId}|`) &&
        unit !== `${connectionId}|` &&
        !present.has(unit)
      ) {
        this.retireUnit(unit);
      }
    }
  }

  private async pagedTables(
    connectionId: string,
    databaseName: string,
    schemaName: string,
    query: (limit: number, offset: number) => string,
    toTable: (row: Record<string, string>) => DbTable,
  ): Promise<DbTable[]> {
    const tables: DbTable[] = [];
    const size = this.config.pageSize;
    for (let offset = 0; ; offset += size) {
      const rows = await this.sql(connectionId, databaseName, schemaName, query(size, offset));
      tables.push(...rows.map(toTable));
      if (rows.length < size) break;
    }
    return tables;
  }

  private async syncMysql(
    conn: ConnectionInfo,
    base: string,
    schemas: DataGripSchema[],
  ): Promise<IndexEntry[]> {
    const names = this.databaseNames(schemas, 'mysql', 'schemaName');
    const entries: IndexEntry[] = [];
    for (const database of names) {
      try {
        const tables = (
          await this.pagedTables(
            conn.id,
            '',
            database,
            (l, o) => mysqlTablesQuery(database, l, o),
            mysqlTable,
          )
        ).filter((table) => !this.objectExcluded(database, table.name));
        const files = this.writeRelational(conn, base, database, undefined, tables);
        files.push(this.writeDatabaseIndex(conn, base, database, tables.map(tableEntry)));
        this.commitUnit(`${conn.id}|${database}`, files);
        entries.push({ name: database, kind: 'database', detail: `${tables.length} tablo/view` });
      } catch (error) {
        this.warn(`${conn.name} ${database} failed`, error);
        entries.push({ name: database, kind: 'database', detail: 'okunamadı' });
      }
    }
    this.retireMissingDatabases(conn.id, names);
    return entries;
  }

  private async syncPostgres(
    conn: ConnectionInfo,
    base: string,
    schemas: DataGripSchema[],
  ): Promise<IndexEntry[]> {
    const names = this.databaseNames(schemas, 'postgresql', 'databaseName');
    const entries: IndexEntry[] = [];
    for (const database of names) {
      const userSchemas = schemas
        .filter((schema) => schema.databaseName === database)
        .map((schema) => schema.schemaName)
        .filter(
          (name) => !SYSTEM_PG_SCHEMA.test(name) && !this.databaseExcluded(`${database}.${name}`),
        )
        .sort();
      try {
        const files: string[] = [];
        const index: IndexEntry[] = [];
        for (const schema of userSchemas) {
          const tables = (
            await this.pagedTables(
              conn.id,
              database,
              schema,
              (l, o) => postgresTablesQuery(schema, l, o),
              postgresTable,
            )
          ).filter(
            (table) =>
              !this.objectExcluded(database, `${schema}.${table.name}`) &&
              !this.objectExcluded(database, table.name),
          );
          files.push(...this.writeRelational(conn, base, database, schema, tables));
          index.push(
            ...tables.map((table) => ({ ...tableEntry(table), name: `${schema}.${table.name}` })),
          );
        }
        files.push(this.writeDatabaseIndex(conn, base, database, index));
        this.commitUnit(`${conn.id}|${database}`, files);
        entries.push({
          name: database,
          kind: 'database',
          detail: `${index.length} tablo/view, şemalar: ${userSchemas.join(', ') || '-'}`,
        });
      } catch (error) {
        this.warn(`${conn.name} ${database} failed`, error);
        entries.push({ name: database, kind: 'database', detail: 'okunamadı' });
      }
    }
    this.retireMissingDatabases(conn.id, names);
    return entries;
  }

  private writeRelational(
    conn: ConnectionInfo,
    base: string,
    database: string,
    schema: string | undefined,
    tables: DbTable[],
  ): string[] {
    return tables.map((table) => {
      const relPath = [
        base,
        safeName(database),
        schema ? safeName(schema) : undefined,
        `${safeName(table.name)}.md`,
      ]
        .filter(Boolean)
        .join('/');
      return this.write(
        relPath,
        this.frontmatter(conn, {
          database,
          schema,
          object: table.name,
          kind: table.kind,
          column_count: table.columns.length,
        }),
        renderRelationalTable(conn, database, schema, table),
      );
    });
  }

  private writeDatabaseIndex(
    conn: ConnectionInfo,
    base: string,
    database: string,
    entries: IndexEntry[],
  ): string {
    return this.write(
      `${base}/${safeName(database)}/_index.md`,
      this.frontmatter(conn, { database, kind: 'database', object_count: entries.length }),
      renderDatabaseIndex(conn, database, entries),
    );
  }

  private async mongoFields(
    conn: ConnectionInfo,
    schema: DataGripSchema,
    collection: string,
  ): Promise<MongoField[] | undefined> {
    const payload = await this.call('get_database_object_description', {
      connectionId: conn.id,
      databaseName: schema.databaseName,
      schemaName: schema.schemaName,
      kind: 'table',
      objectName: collection,
    });
    const definitions: string[] = Array.isArray(payload.definitions) ? payload.definitions : [];
    if (definitions.length === 0) return undefined;
    return parseDataGripFields(definitions.join('\n'));
  }

  private async syncMongo(
    conn: ConnectionInfo,
    base: string,
    schemas: DataGripSchema[],
  ): Promise<IndexEntry[]> {
    const names = this.databaseNames(schemas, 'mongodb', 'schemaName');
    const entries: IndexEntry[] = [];
    for (const database of names) {
      const schema = schemas.find((item) => item.schemaName === database) as DataGripSchema;
      try {
        if (!schema.isIntrospected) {
          try {
            await this.call('introspect_schema', {
              connectionId: conn.id,
              databaseName: schema.databaseName,
              schemaName: database,
            });
          } catch (error) {
            this.warn(`${conn.name} ${database} introspection failed, fields skipped`, error);
          }
        }
        const rows = await this.sql(
          conn.id,
          schema.databaseName,
          database,
          MONGO_COLLECTIONS_QUERY,
        );
        const firstCell = rows[0] ? Object.values(rows[0])[0] : undefined;
        const collections = jsonCell<Array<{ n: string; i: unknown }>>(firstCell, [])
          .filter((item) => typeof item?.n === 'string')
          .filter(
            (item) =>
              !SYSTEM_MONGO_COLLECTION.test(item.n) && !this.objectExcluded(database, item.n),
          )
          .sort((a, b) => a.n.localeCompare(b.n));
        const files: string[] = [];
        const index: IndexEntry[] = [];
        for (const item of collections) {
          let fields: MongoField[] | undefined;
          try {
            fields = await this.mongoFields(conn, schema, item.n);
          } catch (error) {
            this.warn(`${conn.name} ${database}.${item.n} fields failed`, error);
          }
          const indexes = parseMongoIndexes(item.i);
          const relPath = this.write(
            `${base}/${safeName(database)}/${safeName(item.n)}.md`,
            this.frontmatter(conn, {
              database,
              object: item.n,
              kind: 'collection',
              field_count: fields?.length,
            }),
            renderMongoCollection(
              conn,
              database,
              item.n,
              fields,
              indexes,
              this.config.mongoMaxFields,
            ),
          );
          files.push(relPath);
          index.push({
            name: item.n,
            kind: 'collection',
            detail: fields
              ? `${fields.length} alan, ${indexes.length} index`
              : `${indexes.length} index`,
          });
        }
        files.push(this.writeDatabaseIndex(conn, base, database, index));
        this.commitUnit(`${conn.id}|${database}`, files);
        entries.push({
          name: database,
          kind: 'database',
          detail: `${collections.length} collection`,
        });
      } catch (error) {
        this.warn(`${conn.name} ${database} failed`, error);
        entries.push({ name: database, kind: 'database', detail: 'okunamadı' });
      }
    }
    this.retireMissingDatabases(conn.id, names);
    return entries;
  }

  private async redisCommand(
    conn: ConnectionInfo,
    db: number,
    command: string,
  ): Promise<Array<Record<string, string>>> {
    return this.sql(conn.id, '', String(db), command);
  }

  private async syncRedis(conn: ConnectionInfo, base: string): Promise<IndexEntry[]> {
    const infoRows = await this.redisCommand(conn, 0, 'INFO keyspace');
    const keyspace = parseKeyspace(infoRows.map((row) => Object.values(row).join('\n')).join('\n'));
    const entries: IndexEntry[] = [];
    const names: string[] = [];
    for (const totals of keyspace) {
      const name = `db${totals.db}`;
      if (this.databaseExcluded(name)) continue;
      names.push(name);
      try {
        const keys = new Set<string>();
        let cursor = '0';
        do {
          const rows = await this.redisCommand(
            conn,
            totals.db,
            `SCAN ${cursor} COUNT ${this.config.redisScanCount}`,
          );
          cursor = rows[0]?.cursor ?? '0';
          for (const key of parseRedisKeyList(rows[0]?.results ?? '')) {
            if (keys.size < this.config.redisMaxKeys) keys.add(key);
          }
        } while (cursor !== '0' && keys.size < this.config.redisMaxKeys);
        const patterns = redisPatterns(Array.from(keys), this.config.redisMaxDistinct).filter(
          (pattern) => !this.objectExcluded(name, pattern.pattern),
        );
        for (const pattern of patterns.slice(0, this.config.redisMaxPatterns)) {
          if (/[\s'"]/.test(pattern.sample)) continue;
          try {
            const rows = await this.redisCommand(conn, totals.db, `TYPE ${pattern.sample}`);
            pattern.type = rows[0] ? Object.values(rows[0])[0] : undefined;
          } catch (error) {
            this.warn(`${conn.name} ${name} TYPE failed for pattern ${pattern.pattern}`, error);
          }
        }
        const relPath = this.write(
          `${base}/${name}.md`,
          this.frontmatter(conn, {
            database: name,
            kind: 'redis-db',
            key_count: totals.keys,
            pattern_count: patterns.length,
          }),
          renderRedisDb(conn, totals.db, totals, keys.size, patterns, this.config.redisMaxPatterns),
        );
        this.commitUnit(`${conn.id}|${name}`, [relPath]);
        entries.push({
          name,
          kind: 'redis db',
          detail: `${totals.keys} key, ${patterns.length} pattern`,
        });
      } catch (error) {
        this.warn(`${conn.name} ${name} failed`, error);
        entries.push({ name, kind: 'redis db', detail: 'okunamadı' });
      }
    }
    this.retireMissingDatabases(conn.id, names);
    return entries;
  }
}

const tableEntry = (table: DbTable): IndexEntry => ({
  name: table.name,
  kind: table.kind,
  detail: [`${table.columns.length} kolon`, table.comment].filter(Boolean).join(', '),
});
