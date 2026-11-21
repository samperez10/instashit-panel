export type KeepaliveMode = 'off' | 'always' | 'windows';
export interface TimeWindow { start: string; end: string }
export interface KeepaliveSettings {
  /** Activity lease length in seconds. The cron renews every minute. */
  leaseTtlSeconds: number;
  /** Lease name; stores the lease under this key on every machine. */
  leaseName: string;
  /** Reset the run timer before the free-plan max-run cap. */
  rotate: boolean;
  /** Rotate when this many minutes of run time remain. */
  rotateMarginMinutes: number;
  /** Wake a manually suspended or stopped machine before renewing. */
  autoResume: boolean;
  /** Maximum number of machines allowed to have keepalive enabled at once. */
  maxMachines: number;
}
export type KeepaliveResultKind = '' | 'lease' | 'rotation' | 'wake' | 'skip' | 'off';
export interface KeepalivePolicy {
  machineId: string; accountId: string; machineName: string; mode: KeepaliveMode;
  timezone: string; windows: TimeWindow[]; lastCheckedAt: number | null;
  lastState: string; lastResult: string; lastError: string;
  lastKind: KeepaliveResultKind;
  /** When the active activity lease expires, as reported by InstaBox. */
  leaseExpiresAt: string | null;
  /** Minutes left in the current run; null when unlimited or unknown. */
  runLeftMinutes: number | null;
  /** Platform cooldown end, during which nothing can wake the machine. */
  cooldownUntil: string | null;
}
export interface KeepaliveOverview {
  intervalMinutes: number; maxMachines: number;
  settings: KeepaliveSettings;
  policies: KeepalivePolicy[]; lastRunAt: number | null;
}
export const KEEPALIVE_INTERVAL_MINUTES = 1;
export const KEEPALIVE_MAX_MACHINES = 5;
export const KEEPALIVE_MIN_MACHINES = 1;
export const KEEPALIVE_FREE_PLAN_MACHINES = 20;
export const KEEPALIVE_HARD_MAX_MACHINES = 200;
export const KEEPALIVE_DEFAULTS: KeepaliveSettings = {
  leaseTtlSeconds: 300,
  leaseName: 'keepalive',
  rotate: true,
  rotateMarginMinutes: 10,
  autoResume: true,
  maxMachines: KEEPALIVE_MAX_MACHINES,
};
export const KEEPALIVE_MAX_TTL = 3600;
export const KEEPALIVE_MIN_TTL = 120;
export const KEEPALIVE_MAX_MARGIN = 120;

export function validateSettings(value: unknown): KeepaliveSettings {
  const body = value as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') throw new Error('Keepalive settings are required.');
  const ttl = Number(body.leaseTtlSeconds);
  if (!Number.isSafeInteger(ttl) || ttl < KEEPALIVE_MIN_TTL || ttl > KEEPALIVE_MAX_TTL)
    throw new Error(`Lease length must be an integer from ${KEEPALIVE_MIN_TTL} to ${KEEPALIVE_MAX_TTL} seconds.`);
  const name = typeof body.leaseName === 'string' ? body.leaseName.trim() : '';
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(name))
    throw new Error('Lease name must be 1-64 characters: letters, digits, dot, dash or underscore.');
  const margin = Number(body.rotateMarginMinutes);
  if (!Number.isSafeInteger(margin) || margin < 1 || margin > KEEPALIVE_MAX_MARGIN)
    throw new Error(`Rotation margin must be an integer from 1 to ${KEEPALIVE_MAX_MARGIN} minutes.`);
  if (typeof body.rotate !== 'boolean' || typeof body.autoResume !== 'boolean')
    throw new Error('Rotation and auto-resume must be on or off.');
  const maxMachines = body.maxMachines === undefined ? KEEPALIVE_MAX_MACHINES : Number(body.maxMachines);
  if (!Number.isSafeInteger(maxMachines) || maxMachines < KEEPALIVE_MIN_MACHINES || maxMachines > KEEPALIVE_HARD_MAX_MACHINES)
    throw new Error(`Max keepalive machines must be an integer from ${KEEPALIVE_MIN_MACHINES} to ${KEEPALIVE_HARD_MAX_MACHINES}.`);
  return { leaseTtlSeconds: ttl, leaseName: name, rotate: body.rotate, rotateMarginMinutes: margin, autoResume: body.autoResume, maxMachines };
}

export function validateSchedule(value: unknown): { mode: KeepaliveMode; timezone: string; windows: TimeWindow[] } {
  const body = value as Record<string, unknown> | null;
  if (!body || typeof body.mode !== 'string' || !['off', 'always', 'windows'].includes(body.mode)) throw new Error('Choose a valid keepalive mode.');
  const mode = body.mode as KeepaliveMode;
  const timezone = typeof body.timezone === 'string' ? body.timezone : 'UTC';
  try { new Intl.DateTimeFormat('en', { timeZone: timezone }).format(); }
  catch { throw new Error('Choose a valid IANA timezone, for example Europe/London.'); }
  if (mode !== 'windows') return { mode, timezone, windows: [] };
  if (!Array.isArray(body.windows) || body.windows.length < 1 || body.windows.length > 5)
    throw new Error('Set between 1 and 5 time windows.');
  const occupied = new Set<number>();
  const windows = body.windows.map((entry: unknown) => {
    const window = entry as TimeWindow | null;
    if (!window || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(window.start) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(window.end))
      throw new Error('Times must use HH:mm.');
    const start = minutes(window.start), end = minutes(window.end);
    if (start === end) throw new Error('Start and end cannot match; use "Always on" for all-day keepalive.');
    for (let minute = start; minute !== end; minute = (minute + 1) % 1440) {
      if (occupied.has(minute)) throw new Error('Time windows cannot overlap.');
      occupied.add(minute);
    }
    return { start: window.start, end: window.end };
  });
  return { mode, timezone, windows };
}
function minutes(value: string) {
  const [hour, minute] = value.split(':').map(Number);
  return hour * 60 + minute;
}
export function inKeepaliveWindow(policy: { mode: KeepaliveMode; timezone: string; windows: TimeWindow[] }, timestamp: number): boolean {
  if (policy.mode !== 'windows') return policy.mode === 'always';
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: policy.timezone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).formatToParts(timestamp);
  const current = Number(parts.find(part => part.type === 'hour')?.value) * 60 + Number(parts.find(part => part.type === 'minute')?.value);
  return policy.windows.some(window => {
    const start = minutes(window.start), end = minutes(window.end);
    return start < end ? current >= start && current < end : current >= start || current < end;
  });
}
export function runLeftMinutes(machine: { maxRunMinutes: number | null; runStartedAt: string | null }, timestamp = Date.now()): number | null {
  if (typeof machine.maxRunMinutes !== 'number' || machine.maxRunMinutes <= 0) return null;
  const started = machine.runStartedAt ? Date.parse(machine.runStartedAt) : NaN;
  if (!Number.isFinite(started)) return null;
  return Math.max(0, Math.round((started + machine.maxRunMinutes * 60000 - timestamp) / 60000));
}
