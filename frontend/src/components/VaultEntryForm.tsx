import React, { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ImagePlus, Link2, Plus, Trash2, X } from 'lucide-react';
import type { VaultCredentialType, VaultEntry, VaultEntryInput, VaultTokenType } from '@/types';
import TagInput from './ui/TagInput';
import {
  FieldLabel,
  FORM_CONTROL_CLASS,
  FORM_TEXTAREA_CLASS,
  PasswordInput,
  SectionCard,
} from './server-form/FormPrimitives';
import {
  resizeImageToDataUrl,
  usesVaultAccountFields,
  vaultConnectionTemplate,
  VAULT_CONNECTION_EXAMPLE,
  VAULT_CONNECTION_SCHEMES,
  VAULT_CONNECTION_FIELDS,
  VAULT_CREDENTIAL_TYPE_LABEL_KEYS,
  VAULT_CREDENTIAL_TYPES,
  VAULT_SECRET_PLACEHOLDER_KEYS,
} from '@/utils/vaultFilters';
import { createVaultEntry, updateVaultEntry } from '@/services/vaultService';
import VaultAvatar from './VaultAvatar';
import VaultAccountLinkPicker from './VaultAccountLinkPicker';

interface CredentialRow {
  key: string;
  type: VaultCredentialType;
  id?: string;
  label: string;
  secret: string;
  stored: boolean;
  link?: { entryId: string; accountId: string; entryName: string | null };
  accountKey?: string;
  prefill?: string;
}

type TokenRow = CredentialRow & { type: VaultTokenType };

interface VaultEntryFormProps {
  entry?: VaultEntry | null;
  defaultTags?: string[];
  tagSuggestions: string[];
  linkableEntries: VaultEntry[];
  onSaved: (entry: VaultEntry) => void;
  onCancel: () => void;
}

let rowCounter = 0;
const nextRowKey = () => `row-${++rowCounter}`;

const emptyRow = (): CredentialRow => ({
  key: nextRowKey(),
  type: 'password',
  label: '',
  secret: '',
  stored: false,
});

const isTokenRow = (row: CredentialRow): row is TokenRow => row.type !== 'password';

const typeOptions = (row: CredentialRow): readonly VaultCredentialType[] =>
  row.id
    ? VAULT_CREDENTIAL_TYPES.filter((type) => (type === 'password') === (row.type === 'password'))
    : VAULT_CREDENTIAL_TYPES;

const initialRows = (entry?: VaultEntry | null): CredentialRow[] => {
  const accountRows = (entry?.accounts ?? []).map(
    (account): CredentialRow => ({
      key: nextRowKey(),
      type: 'password',
      id: account.id,
      label: account.username,
      secret: '',
      stored: account.hasPassword,
      link: account.link,
    }),
  );
  const tokenRows = (entry?.tokens ?? []).map(
    (token): CredentialRow => ({
      key: nextRowKey(),
      type: token.type,
      id: token.id,
      label: token.name,
      secret: '',
      stored: true,
      accountKey: accountRows.find((row) => row.id === token.accountId)?.key,
    }),
  );
  const rows = [...accountRows, ...tokenRows];
  return rows.length ? rows : [emptyRow()];
};

const VaultEntryForm: React.FC<VaultEntryFormProps> = ({
  entry,
  defaultTags,
  tagSuggestions,
  linkableEntries,
  onSaved,
  onCancel,
}) => {
  const { t } = useTranslation();
  const titleId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const isEdit = Boolean(entry);

  const [name, setName] = useState(entry?.name ?? '');
  const [description, setDescription] = useState(entry?.description ?? '');
  const [tags, setTags] = useState<string[]>(entry?.tags ?? defaultTags ?? []);
  const [url, setUrl] = useState(entry?.url ?? '');
  const [host, setHost] = useState(entry?.host ?? '');
  const [port, setPort] = useState(entry?.port ? String(entry.port) : '');
  const [image, setImage] = useState<string | null>(entry?.image ?? null);
  const [credentials, setCredentials] = useState<CredentialRow[]>(() => initialRows(entry));
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const updateCredential = (key: string, patch: Partial<CredentialRow>) =>
    setCredentials((rows) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));

  const changeType = (row: CredentialRow, type: VaultCredentialType) => {
    const patch: Partial<CredentialRow> = { type };
    if (row.prefill && row.secret === row.prefill) {
      patch.secret = '';
      patch.prefill = undefined;
    }
    if (type === 'connectionString' && !row.stored && !(patch.secret ?? row.secret)) {
      const template = vaultConnectionTemplate(url);
      const accounts = credentials.filter(
        (item) => item.type === 'password' && item.key !== row.key,
      );
      patch.secret = template;
      patch.prefill = template;
      patch.accountKey = row.accountKey ?? (accounts.length === 1 ? accounts[0].key : undefined);
    }
    updateCredential(row.key, patch);
  };

  const handleImage = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      setImage(await resizeImageToDataUrl(file));
      setError(null);
    } catch {
      setError(t('vault.imageError'));
    }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (isSubmitting) return;
    if (!name.trim()) {
      setError(t('vault.nameRequired'));
      return;
    }
    const accountRows = credentials.filter((row) => row.type === 'password');
    const tokenRows = credentials.filter(isTokenRow);
    if (tokenRows.some((row) => !row.stored && row.label.trim() && !row.secret)) {
      setError(t('vault.tokenValueRequired'));
      return;
    }
    const accountIndexOf = (row: CredentialRow) =>
      row.accountKey ? accountRows.findIndex((item) => item.key === row.accountKey) : -1;
    if (
      tokenRows.some(
        (row) =>
          row.type === 'connectionString' &&
          usesVaultAccountFields(row.secret) &&
          accountIndexOf(row) < 0,
      )
    ) {
      setError(t('vault.connectionAccountRequired'));
      return;
    }
    const payload: VaultEntryInput = {
      name: name.trim(),
      description,
      tags,
      url,
      host,
      port,
      image,
      accounts: accountRows.map(({ id, label, secret, link }) =>
        link
          ? { id, username: '', link: { entryId: link.entryId, accountId: link.accountId } }
          : { id, username: label, password: secret || undefined },
      ),
      tokens: tokenRows.map((row) => {
        const accountIndex = accountIndexOf(row);
        return {
          id: row.id,
          name: row.label,
          type: row.type,
          token: row.secret || undefined,
          ...(row.type === 'connectionString'
            ? accountIndex >= 0
              ? { accountIndex }
              : { accountId: null }
            : {}),
        };
      }),
    };

    setIsSubmitting(true);
    setError(null);
    try {
      const saved = entry
        ? await updateVaultEntry(entry.id, payload)
        : await createVaultEntry(payload);
      onSaved(saved);
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : t('vault.saveError'));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="hub-server-modal"
        style={{ maxWidth: '48rem' }}
      >
        <div
          className="flex items-center justify-between gap-3 px-5 py-3.5 flex-shrink-0"
          style={{ borderBottom: '1px solid var(--hub-line)', background: 'var(--hub-surface)' }}
        >
          <h2 id={titleId} className="text-[15px] font-semibold text-[var(--hub-ink)] truncate">
            {isEdit ? t('vault.editTitle', { name: entry?.name }) : t('vault.addTitle')}
          </h2>
          <button
            type="button"
            onClick={onCancel}
            disabled={isSubmitting}
            className="hub-icon-btn sm flex-shrink-0"
            aria-label={t('app.closeButton')}
          >
            <X size={15} />
          </button>
        </div>

        <form
          id={`${titleId}-form`}
          noValidate
          onSubmit={handleSubmit}
          className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4"
          style={{ background: 'var(--hub-bg-2)' }}
        >
          {error && (
            <div
              role="alert"
              className="rounded-md px-3 py-2 text-[13px]"
              style={{
                border: '1px solid oklch(0.85 0.1 25)',
                background: 'oklch(0.97 0.03 25)',
                color: 'oklch(0.4 0.18 25)',
              }}
            >
              {error}
            </div>
          )}

          <SectionCard title={t('vault.sectionGeneral')}>
            <div className="flex items-start gap-4">
              <div className="flex flex-col items-center gap-2 flex-shrink-0">
                <VaultAvatar name={name || '?'} image={image} size={64} />
                <div className="flex gap-1">
                  <button
                    type="button"
                    className="hub-icon-btn sm"
                    onClick={() => fileInput.current?.click()}
                    aria-label={t('vault.uploadImage')}
                    title={t('vault.uploadImage')}
                  >
                    <ImagePlus size={13} />
                  </button>
                  {image && (
                    <button
                      type="button"
                      className="hub-icon-btn sm"
                      onClick={() => setImage(null)}
                      aria-label={t('vault.removeImage')}
                      title={t('vault.removeImage')}
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>
                <input
                  ref={fileInput}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  className="hidden"
                  onChange={handleImage}
                />
              </div>
              <div className="flex-1 min-w-0 grid gap-3 md:grid-cols-3">
                <div className="md:col-span-3">
                  <FieldLabel htmlFor="vault-name" required>
                    {t('vault.name')}
                  </FieldLabel>
                  <input
                    id="vault-name"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    maxLength={128}
                    placeholder={t('vault.namePlaceholder')}
                    className={FORM_CONTROL_CLASS}
                    autoFocus
                  />
                </div>
                <div className="md:col-span-3">
                  <FieldLabel htmlFor="vault-description">{t('vault.description')}</FieldLabel>
                  <textarea
                    id="vault-description"
                    value={description}
                    onChange={(event) => setDescription(event.target.value)}
                    maxLength={2000}
                    rows={2}
                    className={FORM_TEXTAREA_CLASS}
                  />
                </div>
                <div className="md:col-span-3">
                  <FieldLabel htmlFor="vault-tags">{t('vault.tags')}</FieldLabel>
                  <TagInput
                    id="vault-tags"
                    value={tags}
                    onChange={setTags}
                    suggestions={tagSuggestions}
                    placeholder={t('vault.tagsPlaceholder')}
                  />
                </div>
              </div>
            </div>
          </SectionCard>

          <SectionCard title={t('vault.sectionConnection')}>
            <div className="grid gap-3 md:grid-cols-6">
              <div className="md:col-span-6">
                <FieldLabel htmlFor="vault-url">{t('vault.url')}</FieldLabel>
                <input
                  id="vault-url"
                  value={url}
                  onChange={(event) => setUrl(event.target.value)}
                  placeholder="mongodb://db.example.com:27017"
                  className={FORM_CONTROL_CLASS}
                />
              </div>
              <div className="md:col-span-4">
                <FieldLabel htmlFor="vault-host">{t('vault.host')}</FieldLabel>
                <input
                  id="vault-host"
                  value={host}
                  onChange={(event) => setHost(event.target.value)}
                  placeholder="10.0.0.12"
                  className={FORM_CONTROL_CLASS}
                />
              </div>
              <div className="md:col-span-2">
                <FieldLabel htmlFor="vault-port">{t('vault.port')}</FieldLabel>
                <input
                  id="vault-port"
                  value={port}
                  onChange={(event) => setPort(event.target.value.replace(/[^0-9]/g, ''))}
                  inputMode="numeric"
                  maxLength={5}
                  placeholder="27017"
                  className={FORM_CONTROL_CLASS}
                />
              </div>
            </div>
          </SectionCard>

          <SectionCard
            title={t('vault.sectionAccounts')}
            description={t('vault.accountsHint')}
            action={
              <div className="flex items-center gap-2">
                <VaultAccountLinkPicker
                  entries={linkableEntries}
                  excludeEntryId={entry?.id}
                  onPick={(source, account) =>
                    setCredentials((rows) => [
                      ...rows.filter((row) => row.id || row.link || row.label.trim() || row.secret),
                      {
                        key: nextRowKey(),
                        type: 'password',
                        label: account.username,
                        secret: '',
                        stored: account.hasPassword,
                        link: { entryId: source.id, accountId: account.id, entryName: source.name },
                      },
                    ])
                  }
                />
                <button
                  type="button"
                  className="hub-btn sm"
                  onClick={() => setCredentials((rows) => [...rows, emptyRow()])}
                >
                  <Plus size={12} /> {t('vault.addAccount')}
                </button>
              </div>
            }
          >
            {credentials.length === 0 ? (
              <p className="text-xs text-[var(--hub-ink-3)]">{t('vault.noAccounts')}</p>
            ) : (
              <div className="space-y-2">
                {credentials.map((row, index) => {
                  const options = typeOptions(row);
                  const labelText =
                    row.type === 'password' ? t('vault.username') : t('vault.credentialName');
                  return (
                    <div key={row.key} className="space-y-1.5">
                      <div className="flex items-center gap-2">
                        {row.link ? (
                          <div
                            className={`${FORM_CONTROL_CLASS} flex-[2] min-w-0 flex items-center gap-2`}
                          >
                            <Link2 size={13} className="flex-shrink-0 text-[var(--hub-accent)]" />
                            <span className="truncate text-[var(--hub-ink)]">
                              {row.label || t('vault.noUsername')}
                            </span>
                            <span className="truncate text-[var(--hub-ink-3)]">
                              {t('vault.linkedFrom', {
                                name: row.link.entryName ?? t('vault.linkMissing'),
                              })}
                            </span>
                          </div>
                        ) : (
                          <>
                            <select
                              value={row.type}
                              onChange={(event) =>
                                changeType(row, event.target.value as VaultCredentialType)
                              }
                              disabled={options.length < 2}
                              aria-label={`${t('vault.credentialType')} ${index + 1}`}
                              className={`${FORM_CONTROL_CLASS} !w-40 flex-shrink-0`}
                            >
                              {options.map((type) => (
                                <option key={type} value={type}>
                                  {t(VAULT_CREDENTIAL_TYPE_LABEL_KEYS[type])}
                                </option>
                              ))}
                            </select>
                            <input
                              value={row.label}
                              onChange={(event) =>
                                updateCredential(row.key, { label: event.target.value })
                              }
                              placeholder={labelText}
                              aria-label={`${labelText} ${index + 1}`}
                              maxLength={row.type === 'password' ? 255 : 128}
                              autoComplete="off"
                              className={`${FORM_CONTROL_CLASS} flex-1 min-w-0`}
                            />
                            <PasswordInput
                              key={`${row.key}-${row.type}`}
                              defaultVisible={row.type === 'connectionString'}
                              value={row.secret}
                              onChange={(event) =>
                                updateCredential(row.key, { secret: event.target.value })
                              }
                              placeholder={
                                row.stored
                                  ? t('vault.passwordStored')
                                  : t(VAULT_SECRET_PLACEHOLDER_KEYS[row.type])
                              }
                              aria-label={`${t(VAULT_CREDENTIAL_TYPE_LABEL_KEYS[row.type])} ${index + 1}`}
                              autoComplete={row.type === 'password' ? 'new-password' : 'off'}
                              className={
                                row.type === 'connectionString'
                                  ? 'flex-[2] min-w-0'
                                  : 'flex-1 min-w-0'
                              }
                            />
                          </>
                        )}
                        <button
                          type="button"
                          className="hub-icon-btn sm flex-shrink-0"
                          onClick={() =>
                            setCredentials((rows) => rows.filter((item) => item.key !== row.key))
                          }
                          aria-label={t('vault.removeAccount')}
                          title={t('vault.removeAccount')}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                      {row.type === 'connectionString' && (
                        <div className="flex items-start gap-2 pl-[10.5rem] pr-9">
                          <select
                            value={row.accountKey ?? ''}
                            onChange={(event) =>
                              updateCredential(row.key, {
                                accountKey: event.target.value || undefined,
                              })
                            }
                            aria-label={`${t('vault.connectionAccount')} ${index + 1}`}
                            className={`${FORM_CONTROL_CLASS} !w-48 flex-shrink-0`}
                          >
                            <option value="">{t('vault.connectionNoAccount')}</option>
                            {credentials
                              .filter((item) => item.type === 'password')
                              .map((item) => (
                                <option key={item.key} value={item.key}>
                                  {item.label || t('vault.noUsername')}
                                  {item.link?.entryName ? ` · ${item.link.entryName}` : ''}
                                </option>
                              ))}
                          </select>
                          <p className="text-[11.5px] leading-snug text-[var(--hub-ink-3)] min-w-0">
                            {t('vault.connectionTemplateHint', {
                              fields: VAULT_CONNECTION_FIELDS,
                              example: VAULT_CONNECTION_EXAMPLE,
                              schemes: VAULT_CONNECTION_SCHEMES,
                            })}
                          </p>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </SectionCard>
        </form>

        <div
          className="flex items-center justify-end gap-2 px-5 py-3 flex-shrink-0"
          style={{ borderTop: '1px solid var(--hub-line)', background: 'var(--hub-surface)' }}
        >
          <button type="button" onClick={onCancel} disabled={isSubmitting} className="hub-btn">
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            form={`${titleId}-form`}
            disabled={isSubmitting}
            className={`hub-btn primary ${isSubmitting ? 'is-loading' : ''}`}
          >
            {isSubmitting ? t('vault.saving') : t('vault.save')}
          </button>
        </div>
      </div>
    </div>
  );
};

export default VaultEntryForm;
