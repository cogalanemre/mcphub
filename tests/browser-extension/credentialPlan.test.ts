import {
  StaleVaultEntryError,
  capturedAccount,
  findEntry,
  linkableSources,
  newEntryInput,
  planSave,
  withAddedAccount,
  withUpdatedPassword,
} from '../../browser-extension/src/credentialPlan.js';
import type { VaultAccount, VaultEntry } from '../../browser-extension/src/types.js';

const entry = (id: string, url: string | null, accounts: VaultAccount[]): VaultEntry => ({
  id,
  name: `${id} panel`,
  description: 'dev environment',
  tags: ['dev'],
  url,
  host: null,
  port: null,
  accounts,
});

const ORIGIN = 'http://10.0.0.5:8080';

const grafana = entry('grafana', `${ORIGIN}/login`, [
  { id: 'admin', username: 'Admin', hasPassword: true },
  { id: 'viewer', username: 'viewer', hasPassword: true },
]);
const shared = entry('shared', 'https://sso.example.com', [
  { id: 'ops', username: 'ops', hasPassword: true },
]);
const linked = entry('linked', `${ORIGIN}/`, [
  {
    id: 'ops-link',
    username: 'ops',
    hasPassword: true,
    link: { entryId: 'shared', accountId: 'ops', entryName: 'shared panel' },
  },
]);

describe('browser extension credential plan', () => {
  describe('planSave', () => {
    const saved = { admin: 'old-secret', viewer: 'view-secret', 'ops-link': 'ops-secret' };

    it('asks nothing when the vault already has this password', () => {
      expect(planSave([grafana], ORIGIN, 'admin', 'old-secret', saved)).toBeNull();
    });

    it('offers an update when the username matches but the password changed', () => {
      expect(planSave([grafana], ORIGIN, ' ADMIN ', 'new-secret', saved)).toEqual({
        kind: 'update',
        entryId: 'grafana',
        accountId: 'admin',
      });
    });

    it('offers to add an unknown username', () => {
      expect(planSave([grafana], ORIGIN, 'editor', 'secret', saved)).toEqual({ kind: 'add' });
    });

    it('offers to add when no entry matches the origin', () => {
      expect(planSave([grafana], 'https://other.example.com', 'admin', 'x', saved)).toEqual({
        kind: 'add',
      });
    });

    it('offers a separate account when the username matches only a linked account', () => {
      expect(planSave([shared, linked], ORIGIN, 'ops', 'site-secret', saved)).toEqual({
        kind: 'separate',
        entryId: 'linked',
        accountId: 'ops-link',
      });
    });

    it('asks nothing when the linked account already resolves to this password', () => {
      expect(planSave([shared, linked], ORIGIN, 'ops', 'ops-secret', saved)).toBeNull();
    });

    it('updates an own account before falling back to a linked one', () => {
      const own = entry('own', `${ORIGIN}/admin`, [
        { id: 'ops-own', username: 'ops', hasPassword: true },
      ]);
      expect(planSave([linked, own], ORIGIN, 'ops', 'site-secret', saved)).toEqual({
        kind: 'update',
        entryId: 'own',
        accountId: 'ops-own',
      });
    });
  });

  describe('findEntry', () => {
    it('returns the entry or fails when it no longer exists', () => {
      expect(findEntry([grafana, shared], 'shared')).toBe(shared);
      expect(() => findEntry([grafana], 'shared')).toThrow(StaleVaultEntryError);
    });
  });

  describe('withUpdatedPassword', () => {
    it('sends every field and keeps the other accounts without passwords', () => {
      expect(withUpdatedPassword(grafana, 'admin', 'new-secret')).toEqual({
        name: 'grafana panel',
        description: 'dev environment',
        tags: ['dev'],
        url: `${ORIGIN}/login`,
        host: null,
        port: null,
        accounts: [
          { id: 'admin', username: 'Admin', password: 'new-secret' },
          { id: 'viewer', username: 'viewer' },
        ],
      });
    });

    it('never rewrites a linked account or its source', () => {
      expect(() => withUpdatedPassword(linked, 'ops-link', 'rotated')).toThrow(
        StaleVaultEntryError,
      );
    });

    it('fails when the account no longer exists', () => {
      expect(() => withUpdatedPassword(grafana, 'gone', 'x')).toThrow(StaleVaultEntryError);
    });
  });

  describe('linkableSources', () => {
    it('offers original accounts of other entries, grouped by entry', () => {
      expect(linkableSources([grafana, shared, linked], null)).toEqual([
        { entry: grafana, accounts: grafana.accounts },
        { entry: shared, accounts: shared.accounts },
      ]);
    });

    it('skips the target entry and accounts it already links', () => {
      expect(linkableSources([grafana, shared, linked], linked)).toEqual([
        { entry: grafana, accounts: grafana.accounts },
      ]);
      expect(linkableSources([grafana, shared], grafana)).toEqual([
        { entry: shared, accounts: shared.accounts },
      ]);
    });
  });

  describe('withAddedAccount', () => {
    it('appends a captured account and keeps links as links', () => {
      expect(withAddedAccount(linked, capturedAccount(' editor ', 'secret')).accounts).toEqual([
        { id: 'ops-link', link: { entryId: 'shared', accountId: 'ops' } },
        { username: 'editor', password: 'secret' },
      ]);
    });

    it('appends a link to an account of another entry', () => {
      const link = { entryId: 'shared', accountId: 'ops' };
      expect(withAddedAccount(grafana, { link }).accounts).toEqual([
        { id: 'admin', username: 'Admin' },
        { id: 'viewer', username: 'viewer' },
        { link },
      ]);
    });
  });

  describe('newEntryInput', () => {
    it('names the entry after the host and drops the query string', () => {
      expect(
        newEntryInput(`${ORIGIN}/login?next=/home#top`, capturedAccount('admin', 'secret')),
      ).toEqual({
        name: '10.0.0.5:8080',
        description: null,
        tags: [],
        url: `${ORIGIN}/login`,
        host: null,
        port: null,
        accounts: [{ username: 'admin', password: 'secret' }],
      });
    });

    it('can start the entry with a linked account', () => {
      const link = { entryId: 'shared', accountId: 'ops' };
      expect(newEntryInput(`${ORIGIN}/login`, { link }).accounts).toEqual([{ link }]);
    });
  });
});
