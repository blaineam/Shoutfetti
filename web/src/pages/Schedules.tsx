import { Mail, MessageSquareText, Plus, Repeat } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Rule } from '../../../src/shared/schedule.ts';
import type { Campaign } from '../../../src/shared/types.ts';
import { api, message, useLoad } from '../api.ts';
import { Dialog, EmptyState, ErrorNote, PageHead, useAction } from '../ui.tsx';
import { language, monthName, t, tm } from '../i18n.ts';

export interface ScheduleRun { at: number; dueAt: number; state: 'sending' | 'sent' | 'skipped'; note: string; queued: number }
export interface Schedule {
  id: number; campaignId: number; campaignName: string; channel: 'sms' | 'email'; name: string; rule: Rule;
  birthdays: '' | 'this' | 'next'; endsAt: number; enabled: boolean; nextAt: number; upcoming: number[]; history: ScheduleRun[];
}
interface Holiday { key: string; name: string; year: number; month: number; day: number }
interface Loaded { schedules: Schedule[]; zone: string; holidays: Holiday[]; warning: string }

const dateOnly = (at: number, zone: string) => new Date(at).toLocaleDateString(language, { timeZone: zone, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
const hourText = (hour: number) => new Date(Date.UTC(2000, 0, 1, hour)).toLocaleTimeString(language, { hour: 'numeric', timeZone: 'UTC' });
const weekday = (day: number) => new Date(Date.UTC(2000, 0, 2 + day)).toLocaleDateString(language, { weekday: 'long', timeZone: 'UTC' });
const monthDay = (month: number, day: number) => new Date(Date.UTC(2000, month - 1, day)).toLocaleDateString(language, { month: 'long', day: 'numeric', timeZone: 'UTC' });

/** A rule in words. */
export function describe(rule: Rule, holidays: Holiday[]): string {
  const time = hourText(rule.hour);
  if (rule.kind === 'monthly') {
    return rule.day === 31 ? t('On the last day of every month at {time}', { time }) : t('On day {day} of every month at {time}', { day: rule.day, time });
  }
  if (rule.kind === 'weekly') return t('Every {weekday} at {time}', { weekday: weekday(rule.weekday), time });
  const days = rule.daysBefore;
  if (rule.kind === 'holiday') {
    const holiday = tm(holidays.find((h) => h.key === rule.holiday)?.name ?? rule.holiday);
    return days ? t('{days} days before {holiday}, every year, at {time}', { days, holiday, time }) : t('On {holiday}, every year, at {time}', { holiday, time });
  }
  const date = monthDay(rule.month, rule.day);
  return days ? t('{days} days before {date}, every year, at {time}', { days, date, time }) : t('On {date} every year at {time}', { date, time });
}

const DEFAULT: { kind: Rule['kind']; day: number; weekday: number; holiday: string; month: number; dateDay: number; daysBefore: number; hour: number } =
  { kind: 'monthly', day: 1, weekday: 5, holiday: 'black-friday', month: 12, dateDay: 1, daysBefore: 7, hour: 9 };

export function Schedules() {
  const loaded = useLoad<Loaded>('/api/schedules');
  const campaigns = useLoad<Campaign[]>('/api/campaigns');
  const [editing, setEditing] = useState<Schedule | 'new' | null>(null);
  const { run, busy, error } = useAction();
  const zone = loaded.data?.zone ?? 'UTC';
  const holidays = loaded.data?.holidays ?? [];

  const toggle = (s: Schedule) => run(async () => {
    await api(`/api/schedules/${s.id}`, 'PUT', { campaignId: s.campaignId, name: s.name, rule: s.rule, birthdays: s.birthdays, endsAt: s.endsAt || 0, enabled: !s.enabled });
    await loaded.reload();
  });
  const skip = (s: Schedule) => run(async () => {
    if (!confirm(t('Skip the next one, on {date}?', { date: dateOnly(s.nextAt, zone) }))) return;
    await api(`/api/schedules/${s.id}/skip`, 'POST', {});
    await loaded.reload();
  });
  const remove = (s: Schedule) => run(async () => {
    if (!confirm(t('Delete “{name}”? Nothing more will be sent by it.', { name: s.name }))) return;
    await api(`/api/schedules/${s.id}`, 'DELETE');
    await loaded.reload();
  });

  return (
    <>
      <PageHead title={t('Repeating sends')} subtitle={t('A message that goes out again by itself: every month, every week, or around a holiday.')}>
        <button className="primary" onClick={() => setEditing('new')} disabled={!campaigns.data?.length}><Plus aria-hidden="true" />{t('New repeating send')}</button>
      </PageHead>
      <ErrorNote>{loaded.error || campaigns.error || error}</ErrorNote>
      <p className="notice">{t('These send by themselves, with nobody checking first. Re-read the message and its audience now and then, and pause one or give it an end date when an offer changes.')}</p>
      {loaded.data?.warning && <p className="notice bad">{tm(loaded.data.warning)}</p>}
      {campaigns.data?.length === 0 && <p className="muted">{t('Write a message first, under Messages. Then repeat it here.')}</p>}
      <div className="card">
        {loaded.data?.schedules.length === 0 && <EmptyState icon={Repeat} title={t('No repeating sends yet')}>{t('Try your birthday-month message on the 1st of every month, or a sale before Black Friday.')}</EmptyState>}
        <ul className="list">
          {loaded.data?.schedules.map((s) => (
            <li key={s.id} className="schedule">
              <div className="row between">
                <span>
                  <strong>{s.name}</strong>{' '}
                  <span className="badge">{s.channel === 'email' ? <Mail aria-label={t('Email')} /> : <MessageSquareText aria-label={t('Text')} />}</span>
                  {!s.enabled && <span className="badge warn">{t('Paused')}</span>}
                  <br />
                  <span className="muted">{describe(s.rule, holidays)}</span>
                  {s.birthdays && <><br /><span className="muted">{s.birthdays === 'this' ? t('People whose birthday is this month') : t('People whose birthday is next month')}</span></>}
                </span>
                <span className="row">
                  <button disabled={busy} onClick={() => toggle(s)}>{s.enabled ? t('Pause') : t('Continue')}</button>
                  <button disabled={busy || !s.enabled} onClick={() => skip(s)}>{t('Skip the next one')}</button>
                  <button disabled={busy} onClick={() => setEditing(s)}>{t('Edit')}</button>
                  <button className="danger" disabled={busy} onClick={() => remove(s)}>{t('Delete')}</button>
                </span>
              </div>
              {s.enabled && s.upcoming.length > 0 && <p className="muted">{t('Next: {dates}', { dates: s.upcoming.slice(0, 3).map((a) => dateOnly(a, zone)).join(' · ') })}{s.endsAt ? ` · ${t('Ends {date}', { date: dateOnly(s.endsAt, zone) })}` : ''}</p>}
              {s.history.length > 0 && (
                <ul className="muted small">
                  {s.history.slice(0, 3).map((h) => (
                    <li key={h.dueAt}>{dateOnly(h.dueAt, zone)}: {h.state === 'sent' ? t('Sent to {count}', { count: h.queued }) : h.state === 'sending' ? t('Sending') : tm(h.note) || t('Skipped')}</li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      </div>
      {editing && campaigns.data && (
        <Editor
          existing={editing === 'new' ? null : editing} campaigns={campaigns.data} holidays={holidays} zone={zone}
          onClose={() => setEditing(null)} onSaved={async () => { setEditing(null); await loaded.reload(); }}
        />
      )}
    </>
  );
}

function Editor({ existing, campaigns, holidays, zone, onClose, onSaved }: {
  existing: Schedule | null; campaigns: Campaign[]; holidays: Holiday[]; zone: string; onClose: () => void; onSaved: () => Promise<void>;
}) {
  const rule = existing?.rule;
  const [form, setForm] = useState({
    campaignId: existing?.campaignId ?? campaigns[0]!.id, name: existing?.name ?? '', birthdays: existing?.birthdays ?? '' as '' | 'this' | 'next',
    kind: rule?.kind ?? DEFAULT.kind, day: rule?.kind === 'monthly' ? rule.day : DEFAULT.day, weekday: rule?.kind === 'weekly' ? rule.weekday : DEFAULT.weekday,
    holiday: rule?.kind === 'holiday' ? rule.holiday : DEFAULT.holiday, month: rule?.kind === 'date' ? rule.month : DEFAULT.month,
    dateDay: rule?.kind === 'date' ? rule.day : DEFAULT.dateDay,
    daysBefore: rule && (rule.kind === 'holiday' || rule.kind === 'date') ? rule.daysBefore : DEFAULT.daysBefore, hour: rule?.hour ?? DEFAULT.hour,
    endsAt: existing?.endsAt ? new Date(existing.endsAt).toISOString().slice(0, 10) : '', understood: Boolean(existing),
  });
  const [times, setTimes] = useState<number[]>([]);
  const [problem, setProblem] = useState('');
  const { run, busy, error } = useAction();
  const set = (patch: Partial<typeof form>) => setForm({ ...form, ...patch });

  const ruleOf = (): Rule => form.kind === 'monthly' ? { kind: 'monthly', day: form.day, hour: form.hour }
    : form.kind === 'weekly' ? { kind: 'weekly', weekday: form.weekday, hour: form.hour }
    : form.kind === 'holiday' ? { kind: 'holiday', holiday: form.holiday as never, daysBefore: form.daysBefore, hour: form.hour }
    : { kind: 'date', month: form.month, day: form.dateDay, daysBefore: form.daysBefore, hour: form.hour };
  const ruleKey = JSON.stringify(ruleOf());

  // The next times, shown as the rule is chosen, so nothing is a surprise.
  useEffect(() => {
    let current = true;
    api<{ times: number[] }>('/api/schedules/preview', 'POST', { rule: ruleOf() }).then(
      (r) => { if (current) { setTimes(r.times); setProblem(''); } },
      (e) => { if (current) { setTimes([]); setProblem(message(e)); } },
    );
    return () => { current = false; };
  }, [ruleKey]);

  const choice = campaigns.find((c) => c.id === form.campaignId);
  const save = () => run(async () => {
    const body = { campaignId: form.campaignId, name: form.name, rule: ruleOf(), birthdays: form.birthdays, endsAt: form.endsAt ? Date.parse(`${form.endsAt}T23:59:59`) : 0 };
    await api(existing ? `/api/schedules/${existing.id}` : '/api/schedules', existing ? 'PUT' : 'POST', body);
    await onSaved();
  });

  return (
    <Dialog title={existing ? t('Change repeating send') : t('New repeating send')} onClose={onClose}>
      <ErrorNote>{error}</ErrorNote>
      <label>{t('Message to send')}
        <select value={form.campaignId} onChange={(e) => set({ campaignId: Number(e.target.value) })}>
          {campaigns.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.channel === 'email' ? t('Email') : t('Text')})</option>)}
        </select>
      </label>
      <label>{t('Name (optional)')}<input value={form.name} maxLength={80} placeholder={choice?.name} onChange={(e) => set({ name: e.target.value })} /></label>
      <label>{t('How often')}
        <select value={form.kind} onChange={(e) => set({ kind: e.target.value as Rule['kind'] })}>
          <option value="monthly">{t('Every month')}</option>
          <option value="weekly">{t('Every week')}</option>
          <option value="holiday">{t('Around a holiday, every year')}</option>
          <option value="date">{t('On a date of your own, every year')}</option>
        </select>
      </label>
      <div className="grid">
        {form.kind === 'monthly' && (
          <label>{t('Day of the month')}
            <select value={form.day} onChange={(e) => set({ day: Number(e.target.value) })}>
              {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{d}</option>)}
              <option value={31}>{t('The last day')}</option>
            </select>
          </label>
        )}
        {form.kind === 'weekly' && (
          <label>{t('Day of the week')}
            <select value={form.weekday} onChange={(e) => set({ weekday: Number(e.target.value) })}>
              {[1, 2, 3, 4, 5, 6, 0].map((d) => <option key={d} value={d}>{weekday(d)}</option>)}
            </select>
          </label>
        )}
        {form.kind === 'holiday' && (
          <label>{t('Holiday')}
            <select value={form.holiday} onChange={(e) => set({ holiday: e.target.value })}>
              {holidays.map((h) => <option key={h.key} value={h.key}>{tm(h.name)} · {monthDay(h.month, h.day)}</option>)}
            </select>
          </label>
        )}
        {form.kind === 'date' && (
          <>
            <label>{t('Month')}<select value={form.month} onChange={(e) => set({ month: Number(e.target.value) })}>{Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>{monthName(i)}</option>)}</select></label>
            <label>{t('Day')}<input type="number" min={1} max={31} value={form.dateDay} onChange={(e) => set({ dateDay: Number(e.target.value) })} /></label>
          </>
        )}
        {(form.kind === 'holiday' || form.kind === 'date') && (
          <label>{t('Days before it')}<input type="number" min={0} max={60} value={form.daysBefore} onChange={(e) => set({ daysBefore: Number(e.target.value) })} /></label>
        )}
        <label>{t('Time of day')}
          <select value={form.hour} onChange={(e) => set({ hour: Number(e.target.value) })}>
            {Array.from({ length: 16 }, (_, i) => i + 6).map((h) => <option key={h} value={h}>{hourText(h)}</option>)}
          </select>
        </label>
      </div>
      {problem ? <p className="notice bad">{tm(problem)}</p> : times.length > 0 && <p className="muted">{t('Next: {dates}', { dates: times.slice(0, 4).map((a) => dateOnly(a, zone)).join(' · ') })}</p>}
      <label>{t('Who gets it')}
        <select value={form.birthdays} onChange={(e) => set({ birthdays: e.target.value as '' | 'this' | 'next' })}>
          <option value="">{t('Everyone the message is for')}</option>
          <option value="this">{t('People whose birthday is this month')}</option>
          <option value="next">{t('People whose birthday is next month')}</option>
        </select>
      </label>
      <label>{t('Stop after (optional)')}<input type="date" value={form.endsAt} onChange={(e) => set({ endsAt: e.target.value })} /></label>
      {!existing && <p><label className="check"><input type="checkbox" checked={form.understood} onChange={(e) => set({ understood: e.target.checked })} />{' '}{t('I understand this sends by itself every time, with nobody checking first.')}</label></p>}
      <p><button className="primary" disabled={busy || !form.understood || Boolean(problem)} onClick={save}>{existing ? t('Save changes') : t('Start repeating')}</button></p>
    </Dialog>
  );
}
