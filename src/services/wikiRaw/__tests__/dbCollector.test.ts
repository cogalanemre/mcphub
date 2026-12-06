import fs from 'fs';
import os from 'os';
import path from 'path';
import { parseWikiRawConfig } from '../config.js';
import { DbCollector } from '../dbCollector.js';
import { RawStore } from '../store.js';

const reply = (payload: unknown) => ({
  content: [{ type: 'text', text: JSON.stringify(payload) }],
});

const csvCell = (value: string) => `"${value.replace(/"/g, '""')}"`;

const csv = (header: string[], rows: string[][]) =>
  [header.join(','), ...rows.map((row) => row.map(csvCell).join(','))].join('\n') + '\n';

const CONNECTIONS = [
  { id: 'my', name: 'Legacy Test', dbms: 'MySQL', jdbcUrl: 'jdbc:mysql://10.0.0.1:3306' },
  { id: 'mg', name: 'Yeni', dbms: 'MongoDB', jdbcUrl: 'mongodb://10.0.0.2:27017' },
  {
    id: 'pg',
    name: 'Notification',
    dbms: 'PostgreSQL',
    jdbcUrl: 'jdbc:postgresql://10.0.0.3:5432/postgres',
  },
  { id: 'rd', name: '0@10.0.0.4', dbms: 'Redis', jdbcUrl: 'jdbc:redis://10.0.0.4:6379/0' },
  { id: 'down', name: 'Kapalı', dbms: 'PostgreSQL', jdbcUrl: 'jdbc:postgresql://10.0.0.5:5432/x' },
];

class FakeDataGrip {
  calls: Array<{ tool: string; args: any }> = [];
  mysqlTables = ['sessions', 'users'];
  mongoCollections = ['rules', 'feed_logs'];

  callTool = async (tool: string, args: any): Promise<any> => {
    this.calls.push({ tool, args });
    expect(args.projectPath).toBe('/dg');
    if (tool === 'list_database_connections') return reply({ connections: CONNECTIONS });
    if (tool === 'test_database_connection') {
      if (args.id === 'down') return reply({ hasProblems: 'YES', summary: 'No route to host.' });
      return reply({
        hasProblems: 'NO',
        connectionInfo: `ConnectionId: ${args.id}\r\nDBMS: Fake (ver. 1)\nDriver: x`,
      });
    }
    if (tool === 'list_database_schemas') {
      if (args.connectionId === 'my') {
        return reply({
          schemas: ['mysql', 'information_schema', 'ept_api_auth'].map((schemaName) => ({
            databaseName: '',
            schemaName,
            isIntrospected: true,
          })),
        });
      }
      if (args.connectionId === 'mg') {
        return reply({
          schemas: ['admin', 'feeds'].map((schemaName) => ({
            databaseName: '',
            schemaName,
            isIntrospected: true,
          })),
        });
      }
      if (args.connectionId === 'pg') {
        return reply({
          schemas: [
            { databaseName: 'payment', schemaName: 'public', isIntrospected: false },
            { databaseName: 'payment', schemaName: 'pg_catalog', isIntrospected: false },
            { databaseName: 'payment', schemaName: 'information_schema', isIntrospected: false },
          ],
        });
      }
    }
    if (tool === 'get_database_object_description') {
      if (args.objectName !== 'rules') return reply({ definitions: [] });
      return reply({
        definitions: ['rules: table\n    + columns\n        _id: ObjectId\n        name: String\n'],
      });
    }
    if (tool === 'execute_sql_query') return reply(this.query(args));
    throw new Error(`unexpected tool ${tool}`);
  };

  private query(args: any): any {
    const q: string = args.queryText;
    if (args.connectionId === 'my') {
      const offset = Number(q.match(/OFFSET (\d+)/)![1]);
      const limit = Number(q.match(/LIMIT (\d+)/)![1]);
      const rows = this.mysqlTables.slice(offset, offset + limit).map((name) => [
        name,
        'BASE TABLE',
        '',
        JSON.stringify([
          { n: 'user_id', t: 'int', null: 'YES', d: null, x: '', c: '', p: 2 },
          { n: 'id', t: 'int', null: 'NO', d: null, x: 'auto_increment', c: 'kimlik', p: 1 },
        ]),
        JSON.stringify([
          { n: 'PRIMARY', col: 'id', seq: 1, u: 1, type: 'BTREE' },
          { n: 'idx_user', col: 'user_id', seq: 1, u: 0, type: 'BTREE' },
        ]),
        name === 'sessions'
          ? JSON.stringify([
              { n: 'fk_user', col: 'user_id', rt: 'users', rs: 'ept_api_auth', rc: 'id', seq: 1 },
            ])
          : '',
      ]);
      return { text: csv(['name', 'kind', 'comment', 'cols', 'idx', 'fks'], rows) };
    }
    if (args.connectionId === 'mg') {
      const data = this.mongoCollections.map((n) => ({
        n,
        i: [
          { v: 2, key: { _id: 1 }, name: '_id_' },
          { v: 2, key: { name: 1 }, name: 'name_search', unique: true },
        ],
      }));
      return { text: csv(['result'], [[JSON.stringify(data)]]) };
    }
    if (args.connectionId === 'pg') {
      expect(args.databaseName).toBe('payment');
      expect(args.schemaName).toBe('public');
      if (!q.includes('OFFSET 0'))
        return { text: csv(['name', 'kind', 'comment', 'cols', 'idx', 'cons'], []) };
      const rows = [
        [
          'wallet_transactions',
          'table',
          '',
          JSON.stringify([
            { n: 'id', t: 'bigint', nn: true, d: "nextval('w_id_seq'::regclass)", c: null },
          ]),
          JSON.stringify([
            {
              n: 'wallet_transactions_pkey',
              def: 'CREATE UNIQUE INDEX wallet_transactions_pkey ON public.wallet_transactions USING btree (id)',
              u: true,
              p: true,
              cols: ['id'],
            },
            {
              n: 'idx_active',
              def: 'CREATE INDEX idx_active ON public.wallet_transactions USING btree (id) WHERE active',
              u: false,
              p: false,
              cols: ['id'],
            },
          ]),
          '',
        ],
      ];
      return { text: csv(['name', 'kind', 'comment', 'cols', 'idx', 'cons'], rows) };
    }
    if (args.connectionId === 'rd') {
      if (q === 'INFO keyspace')
        return { text: csv(['value'], [['# Keyspace\r\ndb0:keys=3,expires=1,avg_ttl=5\r\n']]) };
      if (q.startsWith('SCAN')) {
        return {
          text: csv(
            ['cursor', 'results'],
            [['0', "['bull:q:1', 'bull:q:2', 'session:secret value']"]],
          ),
        };
      }
      if (q.startsWith('TYPE')) return { text: csv(['value'], [['hash']]) };
    }
    throw new Error(`unexpected query ${q}`);
  }
}

describe('DbCollector', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-db-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const config = (extra: Record<string, unknown> = {}) =>
    parseWikiRawConfig({
      outputDir: dir,
      db: {
        projectPath: '/dg',
        requestDelayMs: 0,
        pageSize: 1,
        labels: { mg: { env: 'prod' } },
        ...extra,
      },
    }).db!;

  const read = (rel: string) => fs.readFileSync(path.join(dir, rel), 'utf8');

  it('writes schema-only documents for every DBMS and skips system databases', async () => {
    const fake = new FakeDataGrip();
    const changes = await new DbCollector(config(), new RawStore(dir), {
      callTool: fake.callTool,
    }).run();

    const sessions = read('db/mysql-10.0.0.1-3306/ept_api_auth/sessions.md');
    expect(sessions).toContain('source: db');
    expect(sessions).toContain('connection: Legacy Test');
    expect(sessions).toMatch(/- `id` int, NOT NULL, auto_increment — kimlik\n- `user_id` int\n/);
    expect(sessions).toContain('## Primary key\n\n`id`');
    expect(sessions).toContain('- `idx_user` (user_id)');
    expect(sessions).toContain('FOREIGN KEY (user_id) REFERENCES ept_api_auth.users(id)');
    expect(fs.existsSync(path.join(dir, 'db/mysql-10.0.0.1-3306/mysql'))).toBe(false);
    expect(read('db/mysql-10.0.0.1-3306/ept_api_auth/_index.md')).toContain('- `users` table');

    const rules = read('db/mongodb-10.0.0.2-27017/feeds/rules.md');
    expect(rules).toContain('env: prod');
    expect(rules).toContain('- `name` String');
    expect(rules).toContain('- `name_search` (name 1) unique');
    expect(rules).not.toContain('_id_');
    expect(read('db/mongodb-10.0.0.2-27017/feeds/feed_logs.md')).toContain(
      'Alan bilgisi alınamadı',
    );
    expect(fs.existsSync(path.join(dir, 'db/mongodb-10.0.0.2-27017/admin'))).toBe(false);

    const wallet = read('db/postgresql-10.0.0.3-5432/payment/public/wallet_transactions.md');
    expect(wallet).toContain("- `id` bigint, NOT NULL, default nextval('w_id_seq'::regclass)");
    expect(wallet).toContain('## Primary key\n\n`id`');
    expect(fs.existsSync(path.join(dir, 'db/postgresql-10.0.0.3-5432/payment/pg_catalog'))).toBe(
      false,
    );

    const redis = read('db/redis-10.0.0.4-6379/db0.md');
    expect(redis).toContain('- `bull:q:{n}` hash, 2 key');
    expect(redis).not.toContain('secret value');
    expect(redis).toContain('- `session:{value}`, 1 key');
    const typeCalls = fake.calls.filter((c) => c.args.queryText?.startsWith('TYPE'));
    expect(typeCalls.map((c) => c.args.queryText)).toEqual(['TYPE bull:q:1']);

    expect(read('db/mysql-10.0.0.1-3306/_connection.md')).toContain('- Sürüm: Fake (ver. 1)');
    expect(changes.warnings.some((w) => w.includes('Kapalı') && w.includes('unreachable'))).toBe(
      true,
    );
    expect(changes.added.length).toBeGreaterThan(5);
  });

  it('marks dropped tables deleted and leaves unreachable connections untouched', async () => {
    const fake = new FakeDataGrip();
    await new DbCollector(config(), new RawStore(dir), { callTool: fake.callTool }).run();
    fake.mysqlTables = ['sessions'];
    const second = await new DbCollector(config(), new RawStore(dir), {
      callTool: fake.callTool,
    }).run();

    expect(second.deleted).toEqual(['db/mysql-10.0.0.1-3306/ept_api_auth/users.md']);
    expect(read('db/mysql-10.0.0.1-3306/ept_api_auth/users.md')).toContain('deleted: true');
    expect(second.updated).toEqual([
      'db/mysql-10.0.0.1-3306/ept_api_auth/_index.md',
      'db/mysql-10.0.0.1-3306/_connection.md',
    ]);
    expect(second.added).toEqual([]);
  });

  it('keeps partial index predicates and separates names that differ only by case', async () => {
    const fake = new FakeDataGrip();
    fake.mongoCollections = ['rules', 'Rules'];
    await new DbCollector(config({ connections: ['mg', 'pg'] }), new RawStore(dir), {
      callTool: fake.callTool,
    }).run();
    expect(read('db/postgresql-10.0.0.3-5432/payment/public/wallet_transactions.md')).toContain(
      '- `idx_active` (id) btree, where active',
    );
    expect(read('db/mongodb-10.0.0.2-27017/feeds/rules.md')).toContain('# feeds.rules');
    expect(read('db/mongodb-10.0.0.2-27017/feeds/Rules~2.md')).toContain('# feeds.Rules');
  });

  it('honours connection and object filters', async () => {
    const fake = new FakeDataGrip();
    await new DbCollector(
      config({ connections: ['my'], excludeObjects: ['^users$'] }),
      new RawStore(dir),
      { callTool: fake.callTool },
    ).run();
    expect(fs.existsSync(path.join(dir, 'db/mysql-10.0.0.1-3306/ept_api_auth/sessions.md'))).toBe(
      true,
    );
    expect(fs.existsSync(path.join(dir, 'db/mysql-10.0.0.1-3306/ept_api_auth/users.md'))).toBe(
      false,
    );
    expect(fs.existsSync(path.join(dir, 'db/mongodb-10.0.0.2-27017'))).toBe(false);
  });
});
