import {
  csvRecords,
  parseCsv,
  parseDataGripFields,
  parseJdbcUrl,
  parseKeyspace,
  parseMongoIndexes,
  parseRedisKeyList,
  redisPatterns,
  shortIndexMethod,
} from '../dbFormat.js';

describe('dbFormat', () => {
  it('parses DataGrip CSV with quoted JSON cells', () => {
    const text = 'name,cols\nsessions,"[{""n"": ""id""}]"\nusers,""\n';
    expect(parseCsv(text)).toEqual([
      ['name', 'cols'],
      ['sessions', '[{"n": "id"}]'],
      ['users', ''],
    ]);
    expect(csvRecords('value\n"a\r\nb"\n')).toEqual([{ value: 'a\r\nb' }]);
  });

  it('parses JDBC urls', () => {
    expect(parseJdbcUrl('jdbc:mysql://10.255.7.118:3306')).toEqual({
      host: '10.255.7.118',
      port: '3306',
    });
    expect(parseJdbcUrl('mongodb://192.168.35.76:27017')).toEqual({
      host: '192.168.35.76',
      port: '27017',
    });
    expect(parseJdbcUrl('jdbc:postgresql://192.168.27.94:5432/postgres')).toEqual({
      host: '192.168.27.94',
      port: '5432',
    });
    expect(parseJdbcUrl('jdbc:redis://10.255.7.2:6379/0')).toEqual({
      host: '10.255.7.2',
      port: '6379',
    });
  });

  it('reads Mongo fields from a DataGrip description and collapses dynamic keys', () => {
    const definition = [
      'rules: table',
      '    + columns',
      '        _id: ObjectId',
      '        stats.2024: Int64',
      '        stats.2025: Int32',
      '        name: String',
      '    + indices',
      '        name_idx: index (name)',
    ].join('\n');
    expect(parseDataGripFields(definition)).toEqual([
      { path: '_id', types: ['ObjectId'] },
      { path: 'name', types: ['String'] },
      { path: 'stats.{key}', types: ['Int32', 'Int64'] },
    ]);
  });

  it('keeps useful Mongo index options and drops the default _id index', () => {
    const indexes = parseMongoIndexes([
      { v: 2, key: { _id: 1 }, name: '_id_', ns: 'feeds.rules' },
      { v: 2, key: { status: 1, created_at: -1 }, name: 'status_created', unique: true },
      { v: 2, key: { created_at: 1 }, name: 'ttl', expireAfterSeconds: 3600 },
    ]);
    expect(indexes).toEqual([
      {
        name: 'status_created',
        keys: [
          ['status', '1'],
          ['created_at', '-1'],
        ],
        options: ['unique'],
      },
      { name: 'ttl', keys: [['created_at', '1']], options: ['ttl 3600s'] },
    ]);
  });

  it('parses Redis SCAN output and INFO keyspace', () => {
    expect(parseRedisKeyList(`['bull:q:1', "it's", 'a\\'b']`)).toEqual(['bull:q:1', "it's", "a'b"]);
    expect(
      parseKeyspace('# Keyspace\r\ndb0:keys=6307,expires=2672,avg_ttl=1\r\ndb14:keys=5,expires=0'),
    ).toEqual([
      { db: 0, keys: 6307, expires: 2672 },
      { db: 14, keys: 5, expires: 0 },
    ]);
  });

  it('turns Redis keys into patterns without values', () => {
    const keys = [
      'bull:ingestion-queue:1',
      'bull:ingestion-queue:2',
      'bull:ingestion-queue:stalled-check',
      'd492dfe3e686464be0b7f16d4eec4cd1',
      '8e4eb2a383aaa66aa917dc47fa5285f5',
      ...Array.from(
        { length: 5 },
        (_, i) => `repository::team-${i}/svc::blobs::sha256:${'a'.repeat(63)}${i}`,
      ),
    ];
    const patterns = redisPatterns(keys, 3).map(({ pattern, count }) => ({ pattern, count }));
    expect(patterns).toEqual([
      { pattern: 'repository::{*}::blobs::sha256:{hash}', count: 5 },
      { pattern: '{hash}', count: 2 },
      { pattern: 'bull:ingestion-queue:{n}', count: 2 },
      { pattern: 'bull:ingestion-queue:stalled-check', count: 1 },
    ]);
  });

  it('shortens PostgreSQL index definitions', () => {
    expect(shortIndexMethod('CREATE UNIQUE INDEX a ON public.t USING btree (x, y)')).toBe(
      'btree (x, y)',
    );
  });
});
