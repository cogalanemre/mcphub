import type { VaultCredentialType, VaultEntry, VaultTokenType } from '../types';
import { getTagOptions, matchesAnyTag, type TagOption } from './tags';

export const VAULT_IMAGE_SIZE = 128;

export const VAULT_CREDENTIAL_TYPES: readonly VaultCredentialType[] = [
  'password',
  'bearer',
  'apiKey',
  'connectionString',
];

export const VAULT_CREDENTIAL_TYPE_LABEL_KEYS: Record<VaultCredentialType, string> = {
  password: 'vault.typePassword',
  bearer: 'vault.typeBearer',
  apiKey: 'vault.typeApiKey',
  connectionString: 'vault.typeConnectionString',
};

export const VAULT_SECRET_PLACEHOLDER_KEYS: Record<VaultCredentialType, string> = {
  password: 'vault.password',
  bearer: 'vault.secretPlaceholderBearer',
  apiKey: 'vault.secretPlaceholderApiKey',
  connectionString: 'vault.secretPlaceholderConnectionString',
};

export const isVaultHeaderTokenType = (type: VaultTokenType): boolean =>
  type === 'bearer' || type === 'apiKey';

export const VAULT_CONNECTION_FIELDS = '{{username}}, {{password}}, {{host}}, {{port}}';

export const VAULT_CONNECTION_EXAMPLE = 'mongodb://{{username}}:{{password}}@{{host}}:{{port}}/db';

export const usesVaultAccountFields = (template: string): boolean =>
  /\{\{(username|password)\}\}/.test(template);

export const VAULT_CONNECTION_SCHEMES = 'mongodb, mongodb+srv, postgresql, mysql, redis, amqp';

export const vaultConnectionTemplate = (url?: string | null): string => {
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(url?.trim() ?? '')?.[1] ?? 'scheme';
  return `${scheme}://{{username}}:{{password}}@{{host}}:{{port}}`;
};

export const getVaultTagOptions = (entries: readonly VaultEntry[]): TagOption[] =>
  getTagOptions(entries.map((entry) => entry.tags));

export interface VaultFilter {
  tags: readonly string[];
  search: string;
}

export const filterVaultEntries = (
  entries: readonly VaultEntry[],
  { tags, search }: VaultFilter,
): VaultEntry[] => {
  const query = search.trim().toLowerCase();
  return entries.filter((entry) => {
    if (!matchesAnyTag(entry.tags, tags)) return false;
    if (!query) return true;
    return [
      entry.name,
      entry.description,
      entry.url,
      entry.host,
      ...entry.tags,
      ...entry.accounts.map((account) => account.username),
      ...(entry.tokens ?? []).map((token) => token.name),
    ].some((value) => typeof value === 'string' && value.toLowerCase().includes(query));
  });
};

export const sortVaultEntries = (entries: readonly VaultEntry[]): VaultEntry[] =>
  [...entries].sort(
    (a, b) =>
      Number(b.starred) - Number(a.starred) ||
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
  );

const VAULT_REFERENCE = /\{\{vault:([A-Za-z0-9-]+)\/([A-Za-z0-9-]+)\}\}/;

export const parseVaultHeaderValue = (
  value: string,
): { prefix: string; entryId: string; tokenId: string; suffix: string } | null => {
  const match = VAULT_REFERENCE.exec(value);
  if (!match) return null;
  return {
    prefix: value.slice(0, match.index),
    entryId: match[1],
    tokenId: match[2],
    suffix: value.slice(match.index + match[0].length),
  };
};

export const vaultReference = (entryId: string, tokenId: string): string =>
  `{{vault:${entryId}/${tokenId}}}`;

export const vaultHeaderValue = (
  headerName: string,
  entryId: string,
  tokenId: string,
  type: VaultTokenType = 'bearer',
): string => {
  const reference = vaultReference(entryId, tokenId);
  return type === 'bearer' && headerName.trim().toLowerCase() === 'authorization'
    ? `Bearer ${reference}`
    : reference;
};

export const vaultBrowsableUrl = (url: string | null | undefined): string | null => {
  if (!url) return null;
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
};

export const vaultEndpoint = (entry: Pick<VaultEntry, 'host' | 'port'>): string | null => {
  if (!entry.host) return entry.port ? `:${entry.port}` : null;
  return entry.port ? `${entry.host}:${entry.port}` : entry.host;
};

export const resizeImageToDataUrl = (file: File, size = VAULT_IMAGE_SIZE): Promise<string> =>
  new Promise((resolve, reject) => {
    if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
      reject(new Error('unsupported'));
      return;
    }
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      const scale = Math.min(1, size / Math.max(image.width, image.height));
      const width = Math.max(1, Math.round(image.width * scale));
      const height = Math.max(1, Math.round(image.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      URL.revokeObjectURL(url);
      if (!context) {
        reject(new Error('canvas'));
        return;
      }
      context.drawImage(image, 0, 0, width, height);
      resolve(canvas.toDataURL('image/png'));
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('decode'));
    };
    image.src = url;
  });
