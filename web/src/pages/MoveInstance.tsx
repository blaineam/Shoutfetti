// Moving to another Shoutfetti: download everything as one sealed file, and restore such a file here. The same restore is offered on a
// brand-new instance's first screen, where the setup code stands in for a sign-in.
import { useEffect, useRef, useState } from 'react';
import { api, useLoad } from '../api.ts';
import { ChunkedUpload, type UploadState } from '../chunked-upload.ts';
import { ErrorNote, useAction, when } from '../ui.tsx';
import { t } from '../i18n.ts';

interface Summary {
  counts: Counts;
  databaseBytes: number;
  mediaFiles: number;
  mediaBytes: number;
  worker: string | null;
}
interface Counts {
  contacts: number;
  campaigns: number;
  flyers: number;
  socialPosts: number;
}
interface Opened {
  stageId: string;
  createdAt: string;
  counts: Counts;
  includesMedia: boolean;
  mediaFiles: number;
  mediaBytes: number;
  worker: string | null;
  from: string;
  sameAddress: boolean;
  replaces: Counts;
}
interface Applied {
  counts: Counts;
  backupName: string;
  restartNeeded: boolean;
  newPhoneCode: boolean;
  mediaCopied: number;
}

const size = (bytes: number) => (bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

export function MoveInstance() {
  const summary = useLoad<Summary>('/api/migration/summary');
  const { run, busy, error } = useAction();
  const [form, setForm] = useState({ passphrase: '', again: '', includeMedia: true, pause: true });
  const [started, setStarted] = useState<'paused' | 'running' | null>(null);
  const found = summary.data;
  return (
    <>
      <div className="card section">
        <h2>{t('Move to another Shoutfetti')}</h2>
        <ErrorNote>{error || summary.error}</ErrorNote>
        <p className="muted">{t('Download everything here as one file, then restore it on another Shoutfetti: a new computer, a NAS, or a server. The file holds your contacts, consent records, messages, flyers, settings and saved logins, so it is sealed with a passphrase that only you know.')}</p>
        {found && <p>{t('What is here: {contacts} contacts, {campaigns} messages, {flyers} flyers, {posts} social posts. Social library: {files} files, {size}.', { contacts: found.counts.contacts, campaigns: found.counts.campaigns, flyers: found.counts.flyers, posts: found.counts.socialPosts, files: found.mediaFiles, size: size(found.mediaBytes) })}</p>}
        <form onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            const { url } = await api<{ url: string }>('/api/migration/export', 'POST', { passphrase: form.passphrase, again: form.again, includeMedia: form.includeMedia, pause: form.pause });
            setStarted(form.pause ? 'paused' : 'running');
            setForm({ ...form, passphrase: '', again: '' });
            location.assign(url);
          });
        }}>
          <div className="grid">
            <label>{t('Choose a passphrase (12 characters or more)')}<input type="password" autoComplete="new-password" minLength={12} required value={form.passphrase} onChange={(e) => setForm({ ...form, passphrase: e.target.value })} /></label>
            <label>{t('Type it again')}<input type="password" autoComplete="new-password" required value={form.again} onChange={(e) => setForm({ ...form, again: e.target.value })} /></label>
          </div>
          {found && found.mediaFiles > 0 && (
            <p><label className="check"><input type="checkbox" checked={form.includeMedia} onChange={(e) => setForm({ ...form, includeMedia: e.target.checked })} />{' '}{t('Include the social library ({size})', { size: size(found.mediaBytes) })}</label></p>
          )}
          <p><label className="check"><input type="checkbox" checked={form.pause} onChange={(e) => setForm({ ...form, pause: e.target.checked })} />{' '}{t('Switch everything off here when I download (recommended: two instances must never both send)')}</label></p>
          <p><button className="primary" disabled={busy}>{t('Download my data')}</button></p>
        </form>
        {started && <div className="notice good" role="status">{started === 'paused' ? t('Your download has started. Keep the file and the passphrase somewhere safe. Everything here is switched off.') : t('Your download has started. Keep the file and the passphrase somewhere safe.')}</div>}
      </div>
      <RestoreMove />
    </>
  );
}

interface Job { kind: 'open' | 'apply' | 'none'; state: 'running' | 'done' | 'error' | 'none'; phase: string; done: number; total: number; result?: unknown; error?: string; status?: number }

/** Follows the long step the server is doing in the background (opening the file, putting it in) until it ends. A dropped connection is just tried again. */
async function follow(headers: Record<string, string>, tick: (job: Job | null) => void): Promise<Job> {
  let lost = 0;
  for (;;) {
    let job: Job;
    try {
      job = await api<Job>('/api/migration/job', 'GET', undefined, headers);
      lost = 0;
    } catch (problem) {
      const status = (problem as { status?: number }).status;
      if ((status !== undefined && status < 500) || ++lost > 400) throw problem;
      tick(null);
      await new Promise((resolve) => setTimeout(resolve, 3000));
      continue;
    }
    if (job.state === 'error') throw Object.assign(new Error(job.error ?? 'Something went wrong.'), { status: job.status });
    if (job.state !== 'running') return job;
    tick(job);
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
}

/** Restore from a move file. `code` is a new instance's setup code, which stands in for a sign-in before anyone has signed in. */
export function RestoreMove({ code }: { code?: string }) {
  const headers: Record<string, string> = code ? { 'x-setup-code': code } : {};
  const { run, busy, error } = useAction();
  const [file, setFile] = useState<File | null>(null);
  const [passphrase, setPassphrase] = useState('');
  const [progress, setProgress] = useState<UploadState | null>(null);
  const sender = useRef<ChunkedUpload | null>(null);
  // Kept after a wrong passphrase, so trying again does not send the file again.
  const [uploadId, setUploadId] = useState<string | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [choices, setChoices] = useState({ keepWorker: false, media: true, confirm: false });
  const [done, setDone] = useState<Applied | null>(null);
  // What the server is doing in the background right now: null when nothing, `lost` when it cannot be reached for a moment.
  const [working, setWorking] = useState<{ kind: 'open' | 'apply'; phase: string; done: number; total: number; lost: boolean } | null>(null);
  const tick = (kind: 'open' | 'apply') => (job: Job | null) => setWorking((was) => (job ? { kind, phase: job.phase, done: job.done, total: job.total, lost: false } : { ...(was ?? { kind, phase: 'opening', done: 0, total: 1 }), lost: true }));
  const await_ = async (kind: 'open' | 'apply') => { try { return await follow(headers, tick(kind)); } finally { setWorking(null); } };
  // After a reload the work carries on and is picked up again, instead of being started over.
  useEffect(() => {
    void (async () => {
      const job = await api<Job>('/api/migration/job', 'GET', undefined, headers).catch(() => null);
      if (!job || job.state === 'none') return;
      if (job.state === 'running' || (job.state === 'done' && job.kind === 'open')) {
        await run(async () => {
          const ended = job.state === 'running' ? await await_(job.kind as 'open' | 'apply') : job;
          if (ended.kind === 'open') setOpened(ended.result as Opened); else { setDone(ended.result as Applied); dispatchEvent(new Event('texting-changed')); }
        });
      }
    })();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const reset = () => { setOpened(null); setFile(null); setPassphrase(''); setProgress(null); setUploadId(null); setChoices({ keepWorker: false, media: true, confirm: false }); };

  return (
    <div className="card section danger-zone">
      <h2>{t('Restore from a move file')}</h2>
      <ErrorNote>{error}</ErrorNote>
      {working && (
        <div role="status" className="notice">
          <progress max={Math.max(1, working.total)} value={working.done} style={{ width: '100%' }} />
          <p>
            {working.lost ? t('Lost touch with the server for a moment. Trying again…')
              : working.phase === 'opening' ? t('Opening the file… {percent}%', { percent: Math.floor((working.done / Math.max(1, working.total)) * 100) })
              : working.phase === 'saving' ? t('Saving a copy of what is here first…')
              : working.phase === 'data' ? t('Putting in your contacts and messages…')
              : t('Copying the social library… {done} of {total} files', { done: working.done, total: working.total })}
          </p>
          <p className="muted">{t('This can take several minutes. Keep this page open, or come back to it later: the work carries on.')}</p>
        </div>
      )}
      {working ? null : done ? (
        <>
          <div className="notice good" role="status">{t('Done: {contacts} contacts restored. A backup of what was here is saved as {backup}.', { contacts: done.counts.contacts, backup: done.backupName })}</div>
          <ul className="list">
            <li>{t('Everything is switched off. Check your accounts, then switch texting, email and posting back on.')}</li>
            {done.restartNeeded && <li>{t('Restart Shoutfetti for the Cloudflare Worker to take effect.')}</li>}
            {done.newPhoneCode && <li>{t('Your iPhone’s shortcut still uses the old address. Make a new setup code under Texting, then paste it into the shortcut.')}</li>}
          </ul>
        </>
      ) : opened ? (
        <>
          <p>{t('Made {when} at {address}. It has {contacts} contacts, {campaigns} messages and {flyers} flyers. This replaces {mine} contacts here.', { when: when(Date.parse(opened.createdAt)), address: opened.from, contacts: opened.counts.contacts, campaigns: opened.counts.campaigns, flyers: opened.counts.flyers, mine: opened.replaces.contacts })}</p>
          {opened.worker && <p><label className="check"><input type="checkbox" checked={choices.keepWorker} onChange={(e) => setChoices({ ...choices, keepWorker: e.target.checked })} />{' '}{t('Use the Cloudflare Worker from the file ({worker}). This needs a restart.', { worker: opened.worker })}</label></p>}
          {opened.includesMedia && opened.mediaFiles > 0 && <p><label className="check"><input type="checkbox" checked={choices.media} onChange={(e) => setChoices({ ...choices, media: e.target.checked })} />{' '}{t('Copy the social library ({size})', { size: size(opened.mediaBytes) })}</label></p>}
          <p><label className="check"><input type="checkbox" checked={choices.confirm} onChange={(e) => setChoices({ ...choices, confirm: e.target.checked })} />{' '}{t('I understand this replaces everything here.')}</label></p>
          <p className="row">
            <button className="danger" disabled={busy || !choices.confirm} onClick={() => void run(async () => {
              await api('/api/migration/apply', 'POST', { stageId: opened.stageId, ...choices, background: true }, headers);
              setDone((await await_('apply')).result as Applied);
              dispatchEvent(new Event('texting-changed'));
            })}>{t('Replace everything here')}</button>
            <button disabled={busy} onClick={() => void run(async () => { await api(`/api/migration/stage/${opened.stageId}`, 'DELETE', undefined, headers); reset(); })}>{t('Cancel')}</button>
          </p>
        </>
      ) : (
        <>
          <p className="muted">{t('Replaces everything here with the contents of a file made on another Shoutfetti. A backup of what is here is saved first. Your own sign-in stays as it is.')}</p>
          <form onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              if (!file) return;
              let id = uploadId;
              if (!id) {
                // Sent in pieces (a proxy in front of the service takes no more than ~100 MB at a time). A reload carries on from where the server got to.
                const key = 'shoutfetti-upload';
                let resumeId: string | undefined;
                try { const saved = JSON.parse(sessionStorage.getItem(key) ?? 'null'); if (saved && saved.name === file.name && saved.size === file.size && saved.last === file.lastModified) resumeId = saved.id; } catch { /* nothing saved */ }
                const sending = new ChunkedUpload(file, { headers, resumeId, say: (k) => t(k), onState: (st) => {
                  setProgress(st);
                  if (st.uploadId) sessionStorage.setItem(key, JSON.stringify({ id: st.uploadId, name: file.name, size: file.size, last: file.lastModified }));
                } });
                sender.current = sending;
                try { id = await sending.run(); } finally { sender.current = null; }
                sessionStorage.removeItem(key);
                setUploadId(id);
              }
              setProgress(null);
              try {
                await api('/api/migration/open', 'POST', { uploadId: id, passphrase, background: true }, headers);
                setOpened((await await_('open')).result as Opened);
                setUploadId(null);
                setPassphrase('');
              } catch (problem) {
                // Gone from the server (too many tries, or it timed out): the file has to be sent again.
                if ([404, 429].includes((problem as { status?: number }).status ?? 0)) setUploadId(null);
                throw problem;
              }
            }).finally(() => setProgress(null));
          }}>
            <div className="grid">
              <label>{t('Move file')}<input type="file" accept=".sfmove" required onChange={(e) => {
                if (uploadId) void api(`/api/migration/stage/${uploadId}`, 'DELETE', undefined, headers).catch(() => {});
                setUploadId(null);
                setFile(e.target.files?.[0] ?? null);
              }} /></label>
              <label>{t('Passphrase of the file')}<input type="password" autoComplete="off" required value={passphrase} onChange={(e) => setPassphrase(e.target.value)} /></label>
            </div>
            <p><button disabled={busy || !file || (code !== undefined && !code)}>{t('Open the file')}</button></p>
            {progress !== null && progress.phase !== 'error' && progress.phase !== 'done' && (
              <div role="status" className="muted">
                <progress max={Math.max(1, progress.total)} value={progress.phase === 'hashing' ? 0 : progress.sent} style={{ width: '100%' }} />
                <p>
                  {progress.phase === 'hashing' && t('Checking the file… {percent}%', { percent: Number(progress.note) || 0 })}
                  {progress.phase === 'sending' && t('Uploading… {percent}% ({done} of {total} MB, {speed} MB/s)', { percent: Math.floor((progress.sent / Math.max(1, progress.total)) * 100), done: Math.floor(progress.sent / 1048576), total: Math.ceil(progress.total / 1048576), speed: (progress.bytesPerSecond / 1048576).toFixed(1) })}
                  {progress.phase === 'paused' && t('Paused at {percent}%.', { percent: Math.floor((progress.sent / Math.max(1, progress.total)) * 100) })}
                  {progress.phase === 'finishing' && t('Checking that everything arrived…')}
                </p>
                {progress.phase === 'sending' && progress.note && <p>{progress.note}</p>}
                {(progress.phase === 'sending' || progress.phase === 'paused') && (
                  <p>
                    {progress.phase === 'sending' ? <button type="button" onClick={() => sender.current?.pause()}>{t('Pause')}</button> : <button type="button" onClick={() => sender.current?.resume()}>{t('Resume')}</button>}
                    {' '}<button type="button" onClick={() => { sender.current?.cancel(); void api(`/api/migration/upload/${progress.uploadId}`, 'DELETE', undefined, headers).catch(() => {}); sessionStorage.removeItem('shoutfetti-upload'); }}>{t('Cancel')}</button>
                  </p>
                )}
              </div>
            )}
          </form>
        </>
      )}
    </div>
  );
}
