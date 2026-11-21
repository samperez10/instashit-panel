import { useState, type FormEvent } from 'react';
import { AlertTriangle, Check, ChevronDown, HeartPulse, LoaderCircle, Plus, Trash2, Unplug } from 'lucide-react';
import { Modal, type MachineRow } from './App';
import { api } from './api';
import {
  validateSchedule, KEEPALIVE_DEFAULTS, KEEPALIVE_FREE_PLAN_MACHINES, KEEPALIVE_HARD_MAX_MACHINES,
  KEEPALIVE_MAX_MACHINES, KEEPALIVE_MAX_MARGIN, KEEPALIVE_MAX_TTL, KEEPALIVE_MIN_MACHINES, KEEPALIVE_MIN_TTL,
  type KeepaliveMode, type KeepaliveOverview, type KeepaliveSettings, type TimeWindow,
} from '../shared/keepalive';

const zones = ['UTC', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'America/Los_Angeles', 'Asia/Tokyo', 'Asia/Singapore', 'Asia/Shanghai', 'Australia/Sydney'];
const browserZone = () => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
};
const utc = (value: string | number) => new Date(value).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
const stamp = (value: number | null) => value ? new Date(value).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '—';

export default function KeepaliveForm({ row, overview, close, saved }: {
  row: MachineRow; overview: KeepaliveOverview; close: () => void; saved: (value: KeepaliveOverview) => void;
}) {
  const current = overview.policies.find(policy => policy.machineId === row.machine.id);
  const initialSettings: KeepaliveSettings = { ...KEEPALIVE_DEFAULTS, ...(overview.settings || {}) };
  const [mode, setMode] = useState<KeepaliveMode>(current?.mode || 'off');
  const [timezone, setTimezone] = useState(current?.timezone || browserZone());
  const [windows, setWindows] = useState<TimeWindow[]>(current?.windows.length ? current.windows : [{ start: '09:00', end: '18:00' }]);
  const [accountId, setAccountId] = useState(row.sources.some(account => account.id === current?.accountId && account.enabled) ? current!.accountId : row.account.id);
  const [settings, setSettings] = useState<KeepaliveSettings>(initialSettings);
  const [ackPaidPlan, setAckPaidPlan] = useState(initialSettings.maxMachines > KEEPALIVE_FREE_PLAN_MACHINES);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [release, setRelease] = useState(false), [advanced, setAdvanced] = useState(false);

  const maxCap = Math.max(KEEPALIVE_MIN_MACHINES, Number(settings.maxMachines) || KEEPALIVE_MAX_MACHINES);
  const cycleMinutes = Math.ceil(maxCap / 8);
  const recommendedTtl = Math.min(KEEPALIVE_MAX_TTL, Math.max(KEEPALIVE_DEFAULTS.leaseTtlSeconds, cycleMinutes * 60 + 120));
  const estWritesK = Math.round((Math.min(maxCap, 8) * 1440 * 2.2) / 1000);
  const activeCount = overview.policies.filter(policy => policy.mode !== 'off').length;
  const needsPaidAck = maxCap > KEEPALIVE_FREE_PLAN_MACHINES && maxCap !== initialSettings.maxMachines;

  async function save(event: FormEvent) {
    event.preventDefault(); setError('');
    if (needsPaidAck && !ackPaidPlan) {
      setAdvanced(true);
      setError('Confirm that you understand the Cloudflare plan and lease-length implications before saving a limit above ' + KEEPALIVE_FREE_PLAN_MACHINES + '.');
      return;
    }
    try {
      const policy = validateSchedule({ mode, timezone, windows });
      setBusy(true);
      const next = await api<KeepaliveOverview>('/api/keepalive', { method: 'PUT', body: settings });
      saved(await api<KeepaliveOverview>('/api/accounts/' + accountId + '/machines/' + row.machine.id + '/keepalive', { method: 'PUT', body: policy }));
      setSettings(next.settings);
      close();
    } catch (error) { setError(error instanceof Error ? error.message : 'Could not save. Try again.'); }
    finally { setBusy(false); }
  }
  async function dropLease() {
    setBusy(true); setError('');
    try { saved(await api<KeepaliveOverview>('/api/accounts/' + accountId + '/machines/' + row.machine.id + '/keepalive/release', { method: 'POST', body: {} })); setRelease(false); }
    catch (error) { setError(error instanceof Error ? error.message : 'Could not release the lease. Try again.'); }
    finally { setBusy(false); }
  }
  const leaseLive = current?.leaseExpiresAt && Date.parse(current.leaseExpiresAt) > Date.now();
  return <Modal title={'Keepalive · ' + row.machine.name} onClose={() => { if (!busy) close(); }}>
    <p className="dialog-description">A lease prevents the 30-minute idle pause. The panel renews it every minute, even when this page is closed.</p>
    <form className="account-form keepalive-form" onSubmit={save}>
      <fieldset disabled={busy}><legend className="sr-only">Keepalive mode</legend>
        {([['off', 'Off', 'Keep the normal idle pause'], ['always', 'Always on', 'Renew the lease around the clock'], ['windows', 'Time windows', 'Renew only inside the windows below']] as const).map(([value, label, description]) =>
          <label className={'keepalive-option' + (mode === value ? ' selected' : '')} key={value}><input type="radio" name="keepalive-mode" value={value} checked={mode === value} onChange={() => setMode(value)}/><span><strong>{label}</strong><small>{description}</small></span></label>)}
      </fieldset>
      {current && <div className={'keepalive-status ' + (leaseLive ? 'live' : 'idle')}>
        <HeartPulse size={16}/>
        <div><strong>{leaseLive ? 'Active' : 'Inactive'}</strong>
          <small>{current.lastKind === 'rotation' ? 'Rotated' : current.lastResult || 'Waiting'}{current.leaseExpiresAt ? ' · until ' + utc(current.leaseExpiresAt) : ''}</small>
          <small>Checked {stamp(current.lastCheckedAt)}{current.runLeftMinutes !== null ? ' · run left ' + current.runLeftMinutes + 'm' : ''}{current.cooldownUntil && Date.parse(current.cooldownUntil) > Date.now() ? ' · cooldown until ' + utc(current.cooldownUntil) : ''}</small>
          {current.lastError && <small className="keepalive-error">{current.lastError}</small>}
        </div>
      </div>}
      {mode !== 'off' && <>
        {row.sources.length > 1 && <label>Acting account<select value={accountId} onChange={event => setAccountId(event.target.value)}>{row.sources.map(account => <option key={account.id} value={account.id}>{account.label}</option>)}</select></label>}
        {mode === 'windows' && <>
          <label>Timezone<input value={timezone} onChange={event => setTimezone(event.target.value)} required placeholder="Europe/London" list="keepalive-timezones"/></label>
          <datalist id="keepalive-timezones">{zones.map(zone => <option key={zone} value={zone}/>)}</datalist>
          <div className="keepalive-windows">{windows.map((window, index) => <div className="keepalive-window" key={index}>
            <label>From<input aria-label={'Window ' + (index + 1) + ' start'} type="time" required value={window.start} onChange={event => setWindows(value => value.map((item, position) => position === index ? { ...item, start: event.target.value } : item))}/></label><span>to</span>
            <label>Until<input aria-label={'Window ' + (index + 1) + ' end'} type="time" required value={window.end} onChange={event => setWindows(value => value.map((item, position) => position === index ? { ...item, end: event.target.value } : item))}/></label>
            <button type="button" className="icon-button" aria-label={'Remove window ' + (index + 1)} disabled={windows.length === 1} onClick={() => setWindows(value => value.filter((_, position) => position !== index))}><Trash2 size={16}/></button>
          </div>)}</div>
          <button className="button" type="button" disabled={windows.length >= 5} onClick={() => setWindows(value => [...value, { start: '19:00', end: '22:00' }])}><Plus size={15}/>Add window ({windows.length}/5)</button>
          <p className="field-help">Windows may cross midnight, for example 22:00–06:00. The start is included and the end is excluded. Keepalive never suspends a machine outside a window.</p>
        </>}
        <div className="notice"><HeartPulse size={17}/><span>At most {maxCap} {maxCap === 1 ? 'machine' : 'machines'} can use keepalive at once ({activeCount} active). You can change this limit in Global renewal settings below.</span></div>
      </>}
      <button type="button" className="keepalive-advanced-toggle" aria-expanded={advanced} onClick={() => setAdvanced(value => !value)}><ChevronDown size={15} className={advanced ? 'open' : ''}/>Global renewal settings</button>
      {advanced && <div className="keepalive-advanced">
        <div className="keepalive-grid">
          <label>Max keepalive machines<input type="number" min={KEEPALIVE_MIN_MACHINES} max={KEEPALIVE_HARD_MAX_MACHINES} step={1} value={settings.maxMachines} onChange={event => {
            const nextMax = Number(event.target.value);
            setSettings({ ...settings, maxMachines: nextMax });
            if (nextMax <= KEEPALIVE_FREE_PLAN_MACHINES) setAckPaidPlan(false);
          }} required/><small className="field-help">Default {KEEPALIVE_MAX_MACHINES} ({KEEPALIVE_MIN_MACHINES}–{KEEPALIVE_HARD_MAX_MACHINES}). Applies to all machines.</small></label>
          <label>Lease length (seconds)<input type="number" min={KEEPALIVE_MIN_TTL} max={KEEPALIVE_MAX_TTL} step={30} value={settings.leaseTtlSeconds} onChange={event => setSettings({ ...settings, leaseTtlSeconds: Number(event.target.value) })} required/><small className="field-help">{KEEPALIVE_MIN_TTL}–{KEEPALIVE_MAX_TTL}; keep it above the check cycle (~{cycleMinutes}m).</small></label>
        </div>
        {maxCap > KEEPALIVE_FREE_PLAN_MACHINES ? <>
          <div className="notice warn" role="status"><AlertTriangle size={17}/><span><strong>Paid plan &amp; longer lease required:</strong> Exceeding {KEEPALIVE_FREE_PLAN_MACHINES} machines goes beyond Cloudflare Free plan safe limits (50 subrequests/tick, 100k D1 writes/day) and may require a <strong>paid Cloudflare Workers / D1 subscription</strong>. At 8 machines per minute, {maxCap} machines take ~{cycleMinutes} minutes per cycle — set Lease length to at least <strong>{recommendedTtl}s</strong>{settings.leaseTtlSeconds < recommendedTtl ? ` (currently ${settings.leaseTtlSeconds}s; leases may expire between checks)` : ''}.</span></div>
          {needsPaidAck && <label className="checkbox-label"><input type="checkbox" checked={ackPaidPlan} onChange={event => setAckPaidPlan(event.target.checked)}/>I understand this may require a paid Cloudflare plan and a longer lease length</label>}
        </> : maxCap > KEEPALIVE_MAX_MACHINES && <div className="notice" role="status"><AlertTriangle size={17}/><span><strong>Plan &amp; timing note:</strong> {maxCap} machines take ~{cycleMinutes} {cycleMinutes === 1 ? 'minute' : 'minutes'} per check cycle (~{estWritesK}k D1 writes/day of Cloudflare Free&apos;s 100k/day limit).{settings.leaseTtlSeconds < recommendedTtl ? ` Set Lease length to at least ${recommendedTtl}s so leases do not expire between checks.` : ' Fits within Cloudflare Free plan limits.'}</span></div>}
        {activeCount > maxCap && <p className="field-help">Currently {activeCount} machines have keepalive on. Existing policies stay active, but no additional machines can enable keepalive until active count is below {maxCap}.</p>}
        <label>Lease name<input value={settings.leaseName} maxLength={64} onChange={event => setSettings({ ...settings, leaseName: event.target.value })} required/><small className="field-help">Letters, digits, dot, dash or underscore. Changing it leaves old leases to expire on their own.</small></label>
        <label className="checkbox-label"><input type="checkbox" checked={settings.rotate} onChange={event => setSettings({ ...settings, rotate: event.target.checked })}/>Rotate before the run cap</label>
        <p className="field-help">When a run is about to hit the free-plan cap, the machine is suspended and resumed immediately. That starts a fresh run before the platform can pause it and start a cooldown. Expect a few seconds of downtime and a possible SSH reconnect.</p>
        {settings.rotate && <label>Rotate with this many minutes left<input type="number" min={1} max={KEEPALIVE_MAX_MARGIN} value={settings.rotateMarginMinutes} onChange={event => setSettings({ ...settings, rotateMarginMinutes: Number(event.target.value) })} required/></label>}
        <label className="checkbox-label"><input type="checkbox" checked={settings.autoResume} onChange={event => setSettings({ ...settings, autoResume: event.target.checked })}/>Wake machines paused or stopped by hand</label>
        <p className="field-help">A lease wakes an idle-paused machine by itself. This fallback also tries wake, resume and start for machines changed by hand.</p>
      </div>}
      {error && <div className="notice error" role="alert">{error}</div>}
      {release && <div className="delete-confirm"><p>Drop the lease now? If keepalive stays on, the next check takes it again within a minute. Turning keepalive off lets the machine idle-pause after 30 minutes.</p><button type="button" className="button danger" disabled={busy} onClick={() => void dropLease()}><Unplug size={15}/>Drop lease</button><button type="button" className="button subtle" onClick={() => setRelease(false)}>Cancel</button></div>}
      <div className="dialog-footer">
        {current && current.mode !== 'off' && <button type="button" className="text-button danger-text" disabled={busy} onClick={() => setRelease(true)}>Drop the lease now</button>}
        <button className="button primary" disabled={busy}>{busy ? <LoaderCircle size={16} className="spin"/> : <Check size={16}/>}Save keepalive</button>
      </div>
    </form>
  </Modal>;
}
