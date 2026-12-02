import type { VaultEntry } from '../../browser-extension/src/types.js';
import {
  ALL_SITES,
  entriesForOrigin,
  fillableAccounts,
  isHubTabUrl,
  isSecureOrigin,
  parseHubUrl,
  webOrigin,
} from '../../browser-extension/src/originPolicy.js';

describe('browser extension origin policy', () => {
  describe('parseHubUrl', () => {
    it('normalizes an https address with a base path', () => {
      expect(parseHubUrl(' https://hub.example.com:8443/mcphub/?tab=1#vault ')).toEqual({
        ok: true,
        baseUrl: 'https://hub.example.com:8443/mcphub',
        origin: 'https://hub.example.com:8443',
        permission: 'https://hub.example.com/*',
      });
    });

    it('accepts plain http only for localhost addresses', () => {
      expect(parseHubUrl('http://localhost:3000')).toMatchObject({
        ok: true,
        baseUrl: 'http://localhost:3000',
        permission: 'http://localhost/*',
      });
      expect(parseHubUrl('http://127.0.0.1:3000/')).toMatchObject({ ok: true });
      expect(parseHubUrl('http://mcphub.localhost')).toMatchObject({ ok: true });
      expect(parseHubUrl('http://10.0.0.5:3000')).toEqual({ ok: false, reason: 'insecure' });
      expect(parseHubUrl('http://hub.example.com')).toEqual({ ok: false, reason: 'insecure' });
    });

    it('rejects addresses that are not plain web URLs', () => {
      expect(parseHubUrl('hub.example.com')).toEqual({ ok: false, reason: 'invalid' });
      expect(parseHubUrl('ftp://hub.example.com')).toEqual({ ok: false, reason: 'invalid' });
      expect(parseHubUrl('https://user:secret@hub.example.com')).toEqual({
        ok: false,
        reason: 'invalid',
      });
    });
  });

  describe('webOrigin', () => {
    it('returns the scheme, host and non-default port', () => {
      expect(webOrigin('https://Example.com:443/login?next=/')).toBe('https://example.com');
      expect(webOrigin('http://10.0.0.5:15672/#/')).toBe('http://10.0.0.5:15672');
    });

    it('ignores missing and non-web URLs', () => {
      expect(webOrigin(null)).toBeNull();
      expect(webOrigin(undefined)).toBeNull();
      expect(webOrigin('mongodb://db.internal:27017')).toBeNull();
      expect(webOrigin('chrome://extensions')).toBeNull();
      expect(webOrigin('not a url')).toBeNull();
    });
  });

  describe('isSecureOrigin', () => {
    it('treats https and loopback http as secure', () => {
      expect(isSecureOrigin('https://example.com')).toBe(true);
      expect(isSecureOrigin('http://localhost:3000')).toBe(true);
      expect(isSecureOrigin('http://127.0.0.5:8080')).toBe(true);
      expect(isSecureOrigin('http://[::1]:8080')).toBe(true);
      expect(isSecureOrigin('http://app.localhost')).toBe(true);
    });

    it('treats other plain http origins as insecure', () => {
      expect(isSecureOrigin('http://192.168.1.10:15672')).toBe(false);
      expect(isSecureOrigin('http://intranet.example.com')).toBe(false);
      expect(isSecureOrigin('http://localhost.example.com')).toBe(false);
    });
  });

  describe('isHubTabUrl', () => {
    const hub = { origin: 'https://hub.example.com', baseUrl: 'https://hub.example.com/mcphub' };

    it('matches tabs under the hub base path only', () => {
      expect(isHubTabUrl(hub, 'https://hub.example.com/mcphub')).toBe(true);
      expect(isHubTabUrl(hub, 'https://hub.example.com/mcphub/vault')).toBe(true);
      expect(isHubTabUrl(hub, 'https://hub.example.com/mcphub-other')).toBe(false);
      expect(isHubTabUrl(hub, 'https://hub.example.com:8443/mcphub')).toBe(false);
      expect(isHubTabUrl(hub, 'http://hub.example.com/mcphub')).toBe(false);
    });

    it('matches every path when the hub has no base path', () => {
      const root = { origin: 'http://localhost:3000', baseUrl: 'http://localhost:3000' };
      expect(isHubTabUrl(root, 'http://localhost:3000/login')).toBe(true);
      expect(isHubTabUrl(root, 'http://localhost:3001/login')).toBe(false);
    });
  });

  describe('entriesForOrigin', () => {
    const entries = [
      { id: 'https', url: 'https://console.example.com/login' },
      { id: 'http', url: 'http://console.example.com/login' },
      { id: 'port', url: 'https://console.example.com:8443' },
      { id: 'subdomain', url: 'https://app.console.example.com' },
      { id: 'database', url: 'mongodb://console.example.com:27017' },
      { id: 'none', url: null },
    ];

    it('matches scheme, host and port exactly', () => {
      expect(entriesForOrigin(entries, 'https://console.example.com').map((e) => e.id)).toEqual([
        'https',
      ]);
      expect(entriesForOrigin(entries, 'http://console.example.com').map((e) => e.id)).toEqual([
        'http',
      ]);
      expect(
        entriesForOrigin(entries, 'https://console.example.com:8443').map((e) => e.id),
      ).toEqual(['port']);
    });
  });

  describe('fillableAccounts', () => {
    const entry = (
      id: string,
      url: string | null,
      accounts: VaultEntry['accounts'],
    ): VaultEntry => ({
      id,
      name: id,
      description: null,
      tags: [],
      url,
      host: null,
      port: null,
      accounts,
    });
    const entries = [
      entry('grafana', 'http://10.0.0.5:8080/login', [
        { id: 'admin', username: 'admin', hasPassword: true },
        { id: 'empty', username: '', hasPassword: false },
        { id: 'password-only', username: '', hasPassword: true },
      ]),
      entry('other-port', 'http://10.0.0.5:9090', [
        { id: 'ops', username: 'ops', hasPassword: true },
      ]),
      entry('no-accounts', 'http://10.0.0.5:8080', []),
    ];

    it('lists accounts with a username or password on the matching origin', () => {
      expect(
        fillableAccounts(entries, 'http://10.0.0.5:8080').map(
          ({ entry, account }) => `${entry.id}/${account.id}`,
        ),
      ).toEqual(['grafana/admin', 'grafana/password-only']);
    });

    it('returns nothing when no entry matches the origin', () => {
      expect(fillableAccounts(entries, 'https://10.0.0.5:8080')).toEqual([]);
    });
  });

  describe('ALL_SITES', () => {
    it('covers plain http and https sites', () => {
      expect(ALL_SITES).toEqual(['http://*/*', 'https://*/*']);
    });
  });
});
