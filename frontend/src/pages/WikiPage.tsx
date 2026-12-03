import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import WikiFileBrowser from '@/components/WikiFileBrowser';
import type { ApiResponse } from '@/types';
import { apiGet } from '@/utils/fetchInterceptor';
import type { WikiTree } from '../../../src/types/wiki';

export default function WikiPage() {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const [response, setResponse] = useState<ApiResponse<WikiTree>>();
  const [revision, setRevision] = useState(0);
  const selectedPath = searchParams.get('path') ?? undefined;

  const load = useCallback(() => {
    void apiGet<ApiResponse<WikiTree>>('/wiki/tree').then((result) => {
      setResponse(result);
      setRevision((value) => value + 1);
    });
  }, []);

  useEffect(load, [load]);

  const tree = response?.success ? response.data : undefined;

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="hub-h1">{t('wiki.title')}</h1>
          <p className="hub-sub">
            {tree ? (
              <>
                <span className="hub-mono">{tree.root}</span> ·{' '}
                {t('wiki.fileCount', { count: tree.files.length })}
              </>
            ) : (
              t('wiki.subtitle')
            )}
          </p>
        </div>
        <button type="button" onClick={load} className="hub-btn">
          <RefreshCw size={14} aria-hidden="true" />
          {t('wiki.refresh')}
        </button>
      </div>
      {!response && (
        <p className="hub-sub" role="status">
          {t('app.loading')}
        </p>
      )}
      {response && !tree && (
        <p role="alert" className="hub-card p-6 text-[var(--hub-err)]">
          {response.message === 'Wiki is not configured'
            ? t('wiki.notConfigured')
            : response.message || t('wiki.requestFailed')}
        </p>
      )}
      {tree?.truncated && <p className="hub-sub mb-3">{t('wiki.truncated')}</p>}
      {tree && (
        <WikiFileBrowser
          files={tree.files}
          selectedPath={selectedPath}
          revision={revision}
          onSelect={(path) => setSearchParams({ path })}
        />
      )}
    </div>
  );
}
