import { useState } from 'react';
import type { BulkPreview, RowResult } from '../../../src/shared/types.ts';
import { api } from '../api.ts';
import { download, ErrorNote, PageHead, useAction } from '../ui.tsx';
import { msg, t, tm } from '../i18n.ts';

const ACTIONS = {
  import: msg('Import contacts (add and update)'),
  update: msg('Update existing contacts only'),
  tag: msg('Add or remove tags'),
  'opt-out': msg('Opt people out'),
  delete: msg('Delete contacts'),
} as const;
type Kind = keyof typeof ACTIONS;

const WORD: Record<string, [label: string, tone: string]> = {
  create: [msg('Will add'), 'good'], update: [msg('Will update'), 'good'], tag: [msg('Will retag'), 'good'],
  delete: [msg('Will delete'), 'warn'], opt_out: [msg('Will opt out'), 'warn'], done: [msg('Done'), 'good'],
  skip: [msg('Skip'), ''], review: [msg('Needs a look'), 'warn'], fail: [msg('Problem'), 'bad'],
};

// After applying, the server's detail is the bare name of what it did.
const DID: Record<string, string> = { create: msg('Added'), update: msg('Updated'), tag: msg('Retagged'), delete: msg('Deleted'), opt_out: msg('Opted out') };

/** `embedded` is inside the setup guide, which has its own heading and does only importing. */
export function Bulk({ embedded = false }: { embedded?: boolean }) {
  const [kind, setKind] = useState<Kind>('import');
  const [channel, setChannel] = useState('sms');
  const [file, setFile] = useState<{ name: string; content: string } | null>(null);
  const [createRows, setCreateRows] = useState<number[]>([]);
  const [preview, setPreview] = useState<BulkPreview | null>(null);
  const [result, setResult] = useState<{ rows: RowResult[]; counts: Record<string, number>; csv: string } | null>(null);
  const [inputKey, setInputKey] = useState(0);
  const { run, busy, error, setError } = useAction();

  const reset = () => { setPreview(null); setResult(null); setCreateRows([]); setError(''); };
  const startOver = () => { reset(); setFile(null); setInputKey((k) => k + 1); };
  const show = (rowsToCreate: number[]) => run(async () => {
    const next = await api<BulkPreview>(`/api/bulk/${kind}/preview`, 'POST', {
      content: file!.content, format: /\.vcf$/i.test(file!.name) ? 'vcard' : 'csv', channel, createRows: rowsToCreate,
    });
    setCreateRows(rowsToCreate);
    setPreview(next);
    setResult(null);
  });
  const apply = () => run(async () => {
    if (kind === 'delete' && !confirm(t('Delete {delete} contacts for good?', { delete: preview!.counts.delete }))) return;
    try {
      setResult(await api(`/api/bulk/${kind}/apply`, 'POST', { planId: preview!.planId }));
    } finally {
      setPreview(null);
    }
  });

  const rows = result?.rows ?? preview?.rows ?? [];
  const changes = preview?.rows.filter((r) => !['skip', 'review', 'fail'].includes(r.action)).length ?? 0;

  return (
    <>
      {!embedded && <PageHead title={t('Import and bulk changes')} subtitle={t('Add or change many contacts from a file. Nothing changes until you check the preview.')} />}
      <div className="card">
        <div className="grid">
          {!embedded && (
            <label>{t('What do you want to do?')}<select value={kind} onChange={(e) => { setKind(e.target.value as Kind); startOver(); }}>
                {Object.entries(ACTIONS).map(([k, label]) => <option key={k} value={k}>{t(label)}</option>)}
              </select>
            </label>
          )}
          {kind === 'opt-out' && (
            <label>{t('Opt out of')}<select value={channel} onChange={(e) => { setChannel(e.target.value); reset(); }}>
                <option value="sms">{t('Texts')}</option><option value="email">{t('Email')}</option><option value="both">{t('Both')}</option>
              </select>
            </label>
          )}
          <label>{kind === 'import' || kind === 'update' ? t('CSV or vCard file') : t('CSV file')}
            <input
              key={inputKey} type="file" accept={kind === 'import' || kind === 'update' ? '.csv,.vcf,text/csv,text/vcard' : '.csv,text/csv'}
              onChange={(e) => {
                const chosen = e.target.files?.[0];
                reset();
                setFile(null);
                if (chosen) void run(async () => setFile({ name: chosen.name, content: await chosen.text() }));
              }}
            />
          </label>
        </div>
        <p className="row">
          <button className="primary" disabled={!file || busy} onClick={() => show([])}>{t('Preview')}</button>
          <a className="button" href={`/api/bulk/${encodeURIComponent(kind)}/template.csv`} download>{t('Download a template')}</a>
          {!embedded && <a className="button" href="/api/export/contacts.csv" download>{t('Export all contacts')}</a>}
        </p>
        <p className="muted">{t('Nothing changes until you check the preview and apply it. A file can never opt anyone in.')}</p>
      </div>
      <ErrorNote>{error}</ErrorNote>
      {(preview || result) && (
        <div className="card">
          <h2>{result ? t('Results') : t('Preview: nothing has changed yet')}</h2>
          <p className="row" role="status">
            {Object.entries((result ?? preview)!.counts).map(([action, count]) => (
              <span key={action} className={`badge ${WORD[action]?.[1] ?? ''}`}>{t(WORD[action]?.[0] ?? action)}: {count}</span>
            ))}
          </p>
          {preview && preview.ignoredColumns.length > 0 && (
            <p className="notice">{t('These columns were not recognized and will be ignored: {join}', { join: preview.ignoredColumns.join(', ') })}</p>
          )}
          <div className="table-wrap">
            <table>
              <thead><tr><th>{t('Row')}</th><th>{t('Result')}</th><th>{t('Contact')}</th><th>{t('Detail')}</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.row}>
                    <td>{r.row}</td>
                    <td><span className={`badge ${WORD[r.action]?.[1] ?? ''}`}>{t(WORD[r.action]?.[0] ?? r.action)}</span></td>
                    <td>{r.label}</td>
                    <td>
                      {Object.hasOwn(DID, r.reason) ? t(DID[r.reason]!) : tm(r.reason)}
                      {preview && (r.action === 'review' || createRows.includes(r.row)) && (
                        <label className="check">
                          <input
                            type="checkbox" checked={createRows.includes(r.row)} disabled={busy}
                            onChange={(e) => show(e.target.checked ? [...createRows, r.row] : createRows.filter((n) => n !== r.row))}
                          />{t('Add as a new person')}</label>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="row">
            {preview && <button className="primary" disabled={!changes || busy} onClick={apply}>{t('Apply {changes} changes', { changes: changes })}</button>}
            {result && <button onClick={() => download('results.csv', result.csv)}>{t('Download results')}</button>}
            <button onClick={startOver}>{result ? t('Start another') : t('Cancel')}</button>
          </p>
        </div>
      )}
    </>
  );
}
