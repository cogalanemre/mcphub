import fs from 'fs';
import path from 'path';
import type { VaultEntry } from '../../frontend/src/types';
import {
  filterVaultEntries,
  getVaultTagOptions,
  parseVaultHeaderValue,
  rankVaultTags,
  sortVaultEntries,
  VAULT_CREDENTIAL_TYPE_LABEL_KEYS,
  VAULT_CREDENTIAL_TYPES,
  VAULT_SECRET_PLACEHOLDER_KEYS,
  vaultBrowsableUrl,
  vaultConnectionTemplate,
  vaultHeaderValue,
  vaultReference,
  vaultTagColor,
} from '../../frontend/src/utils/vaultFilters';

const entry = (name: string, tags: string[] = [], starred = false) =>
  ({ id: name, name, tags, starred, accounts: [] }) as unknown as VaultEntry;

describe('vaultFilters', () => {
  it('puts starred entries first, then sorts by name', () => {
    const entries = [
      entry('beta'),
      entry('Zulu', [], true),
      entry('Alpha'),
      entry('Mike', [], true),
    ];

    expect(sortVaultEntries(entries).map((item) => item.name)).toEqual([
      'Mike',
      'Zulu',
      'Alpha',
      'beta',
    ]);
    expect(entries[0].name).toBe('beta');
  });

  it('orders tag options from the most used to the least used', () => {
    const options = getVaultTagOptions([
      entry('a', ['redis', 'prod']),
      entry('b', ['Mongo', 'prod']),
      entry('c', ['mongo', 'PROD']),
      entry('d', ['kafka']),
    ]);

    expect(options.map(({ value, count }) => `${value}:${count}`)).toEqual([
      'prod:3',
      'mongo:2',
      'kafka:1',
      'redis:1',
    ]);
  });

  it('orders an entry tags by how often each tag is used', () => {
    const rank = new Map([
      ['prod', 0],
      ['mongo', 1],
      ['kafka', 2],
    ]);

    expect(rankVaultTags(['orders', 'Mongo', 'kafka', 'PROD'], rank)).toEqual([
      'PROD',
      'Mongo',
      'kafka',
      'orders',
    ]);
  });

  it('shows every entry without a selection and any selected tag otherwise', () => {
    const entries = [
      entry('Orders', ['mongo', 'prod']),
      entry('Cache', ['redis', 'prod']),
      entry('Reports', ['mongo', 'dev']),
      entry('Untagged'),
    ];
    const names = (tags: string[], search = '') =>
      filterVaultEntries(entries, { tags, search }).map((item) => item.name);

    expect(names([])).toEqual(['Orders', 'Cache', 'Reports', 'Untagged']);
    expect(names(['redis', 'dev'])).toEqual(['Cache', 'Reports']);
    expect(names(['prod'], 'cache')).toEqual(['Cache']);
  });

  it('translates every credential type label and placeholder in every locale', () => {
    const keys = VAULT_CREDENTIAL_TYPES.flatMap((type) => [
      VAULT_CREDENTIAL_TYPE_LABEL_KEYS[type],
      VAULT_SECRET_PLACEHOLDER_KEYS[type],
    ]);
    for (const locale of ['en', 'es', 'fr', 'tr', 'vi', 'zh']) {
      const translations = JSON.parse(
        fs.readFileSync(path.join(process.cwd(), 'locales', `${locale}.json`), 'utf8'),
      );
      for (const key of keys) {
        const value = key.split('.').reduce((node, part) => node?.[part], translations);
        expect([locale, key, typeof value]).toEqual([locale, key, 'string']);
      }
    }
  });

  it('builds plain references for environment variables', () => {
    expect(vaultReference('entry-1', 'token-1')).toBe('{{vault:entry-1/token-1}}');
  });

  it('starts a connection string from every field and the entry URL scheme', () => {
    expect(vaultConnectionTemplate('mongodb+srv://cluster.example.com')).toBe(
      'mongodb+srv://{{username}}:{{password}}@{{host}}:{{port}}',
    );
    expect(vaultConnectionTemplate('db.example.com')).toBe(
      'scheme://{{username}}:{{password}}@{{host}}:{{port}}',
    );
    expect(vaultConnectionTemplate(null)).toBe(
      'scheme://{{username}}:{{password}}@{{host}}:{{port}}',
    );
  });

  it('finds entries by the name of a stored token', () => {
    const withToken = {
      ...entry('Payments'),
      tokens: [{ id: 't1', name: 'Stripe live', type: 'apiKey' }],
    } as VaultEntry;

    expect(
      filterVaultEntries([entry('Orders'), withToken], { tags: [], search: 'stripe' }).map(
        (item) => item.name,
      ),
    ).toEqual(['Payments']);
  });

  it('keeps the familiar environment colors and gives other tags a stable color', () => {
    expect(vaultTagColor('PROD')).toBe('var(--hub-err)');
    expect(vaultTagColor('dev')).toBe('var(--hub-ok)');
    expect(vaultTagColor('Mongo')).toBe(vaultTagColor('mongo'));
    expect(vaultTagColor('mongo')).toMatch(/^oklch\(/);
    expect(vaultTagColor('mongo')).not.toBe(vaultTagColor('redis'));
  });

  it('builds and reads vault references in header values', () => {
    expect(vaultHeaderValue('Authorization', 'entry-1', 'token-1')).toBe(
      'Bearer {{vault:entry-1/token-1}}',
    );
    expect(vaultHeaderValue('X-API-Key', 'entry-1', 'token-1')).toBe('{{vault:entry-1/token-1}}');
    expect(vaultHeaderValue('Authorization', 'entry-1', 'token-1', 'apiKey')).toBe(
      '{{vault:entry-1/token-1}}',
    );
    expect(parseVaultHeaderValue('Bearer {{vault:entry-1/token-1}}')).toEqual({
      prefix: 'Bearer ',
      entryId: 'entry-1',
      tokenId: 'token-1',
      suffix: '',
    });
    expect(parseVaultHeaderValue('Bearer ghp_plain')).toBeNull();
  });

  it('only offers http and https URLs for opening in the browser', () => {
    expect(vaultBrowsableUrl('https://grafana.example.com/d/1')).toBe(
      'https://grafana.example.com/d/1',
    );
    expect(vaultBrowsableUrl('http://10.0.0.5:8080')).toBe('http://10.0.0.5:8080');
    expect(vaultBrowsableUrl('postgres://db.internal:5432/app')).toBeNull();
    expect(vaultBrowsableUrl('javascript://%0Aalert(1)')).toBeNull();
    expect(vaultBrowsableUrl('not a url')).toBeNull();
    expect(vaultBrowsableUrl(null)).toBeNull();
  });
});
