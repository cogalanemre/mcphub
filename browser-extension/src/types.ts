export interface VaultAccountLink {
  entryId: string;
  accountId: string;
}

export interface VaultAccount {
  id: string;
  username: string;
  hasPassword: boolean;
  link?: VaultAccountLink & { entryName: string | null };
}

export interface VaultEntry {
  id: string;
  name: string;
  description: string | null;
  tags: string[];
  url: string | null;
  host: string | null;
  port: number | null;
  accounts: VaultAccount[];
}

export interface VaultSecrets {
  passwords: Record<string, string>;
}

export interface VaultAccountInput {
  id?: string;
  username?: string;
  password?: string;
  link?: VaultAccountLink;
}

export interface VaultEntryInput {
  name: string;
  description: string | null;
  tags: string[];
  url: string | null;
  host: string | null;
  port: number | null;
  accounts: VaultAccountInput[];
}

export type FillResult =
  | { status: 'filled'; foreignAction?: string }
  | { status: 'origin-changed' | 'no-fields' | 'insecure-action' };

export interface CapturedLogin {
  origin: string;
  url: string;
  username: string;
  password: string;
  capturedAt: number;
}

export type SavePlan =
  | { kind: 'update' | 'separate'; entryId: string; accountId: string }
  | { kind: 'add' };

export type SavePrompt = CapturedLogin & SavePlan;

export type CaptureMessage =
  | { type: 'login-submitted'; username: string; password: string }
  | { type: 'login-completed' };
