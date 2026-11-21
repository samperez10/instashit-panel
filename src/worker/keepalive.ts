import {
  inKeepaliveWindow, validateSchedule, validateSettings, runLeftMinutes,
  KEEPALIVE_DEFAULTS, KEEPALIVE_HARD_MAX_MACHINES, KEEPALIVE_INTERVAL_MINUTES, KEEPALIVE_MAX_MACHINES, KEEPALIVE_MIN_MACHINES,
  type KeepaliveMode, type KeepalivePolicy, type KeepaliveOverview, type KeepaliveSettings, type TimeWindow,
} from '../shared/keepalive';
import { decryptKey } from './crypto';
import { type AccountRow, type ActionRow } from './db';
import { PanelError } from './errors';
import { Instabox, type Fetcher, type UpstreamOperation } from './instabox';
import { database, ensureDatabase } from './schema';
import { enableAutomation, migrateAutomation, type AutomationEnv } from './automation';
import type { Machine } from '../shared/types';

export type KeepaliveEnv = AutomationEnv;
interface RuntimeRow {
  lease_expires_at: string; last_kind: string; run_left_minutes: number | null; cooldown_until: string;
}
interface PolicyRow extends Partial<RuntimeRow> {
  machine_id: string; account_id: string; machine_name: string; mode: KeepaliveMode;
  timezone: string; windows_json: string; version: number; action_id: string | null;
  last_checked_at: number | null; last_state: string; last_result: string; last_error: string;
}
const runtimeColumns = `r.lease_expires_at,r.last_kind,r.run_left_minutes,r.cooldown_until`;
const batchSize = 8;
const policySelect = `SELECT k.*,${runtimeColumns} FROM insb_keepalive k
  LEFT JOIN insb_keepalive_runtime r ON r.machine_id=k.machine_id`;

function policyView(row: PolicyRow): KeepalivePolicy {
  return {
    machineId: row.machine_id, accountId: row.account_id, machineName: row.machine_name, mode: row.mode,
    timezone: row.timezone, windows: JSON.parse(row.windows_json) as TimeWindow[],
    lastCheckedAt: row.last_checked_at, lastState: row.last_state, lastResult: row.last_result,
    lastError: row.last_error, lastKind: (row.last_kind || '') as KeepalivePolicy['lastKind'],
    leaseExpiresAt: row.lease_expires_at || null, runLeftMinutes: row.run_left_minutes ?? null,
    cooldownUntil: row.cooldown_until || null,
  };
}

function isMissingMaxMachinesColumn(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current; depth++) {
    if (/(?:no such column:\s*max_machines|has no column named max_machines)/i.test(String(current))) return true;
    current = current instanceof Error ? current.cause : undefined;
  }
  return false;
}

async function addMaxMachinesColumn(db: D1Database): Promise<void> {
  try {
    await db.prepare(
      `ALTER TABLE insb_keepalive_settings ADD COLUMN max_machines INTEGER NOT NULL DEFAULT ${KEEPALIVE_MAX_MACHINES} CHECK (max_machines BETWEEN ${KEEPALIVE_MIN_MACHINES} AND ${KEEPALIVE_HARD_MAX_MACHINES})`,
    ).run();
  } catch (error) {
    if (!/duplicate column name/i.test(String(error))) throw error;
  }
}

export async function keepaliveSettings(db: D1Database): Promise<KeepaliveSettings> {
  type SettingsRow = { lease_ttl: number; lease_name: string; rotate: number; rotate_margin_minutes: number; auto_resume: number; max_machines?: number };
  const query = () => db.prepare('SELECT lease_ttl,lease_name,rotate,rotate_margin_minutes,auto_resume,max_machines FROM insb_keepalive_settings WHERE id=1').first<SettingsRow>();
  let row: SettingsRow | null;
  try { row = await query(); }
  catch (error) {
    if (!isMissingMaxMachinesColumn(error)) throw error;
    await addMaxMachinesColumn(db);
    row = await query();
  }
  if (!row) return { ...KEEPALIVE_DEFAULTS };
  return {
    leaseTtlSeconds: Number(row.lease_ttl) || KEEPALIVE_DEFAULTS.leaseTtlSeconds,
    leaseName: row.lease_name || KEEPALIVE_DEFAULTS.leaseName,
    rotate: Boolean(row.rotate),
    rotateMarginMinutes: Number(row.rotate_margin_minutes) || KEEPALIVE_DEFAULTS.rotateMarginMinutes,
    autoResume: Boolean(row.auto_resume),
    maxMachines: Number(row.max_machines) || KEEPALIVE_DEFAULTS.maxMachines,
  };
}

export async function keepaliveOverview(env: KeepaliveEnv, dataKey?: string): Promise<KeepaliveOverview> {
  const db = database(env);
  await ensureDatabase(db);
  if (dataKey) await migrateAutomation(env, dataKey);
  const [policies, scheduler, settings] = await Promise.all([
    db.prepare(policySelect + ' ORDER BY k.machine_name').all<PolicyRow>(),
    db.prepare('SELECT last_run_at FROM insb_scheduler WHERE id=1').first<{ last_run_at: number | null }>(),
    keepaliveSettings(db),
  ]);
  return {
    intervalMinutes: KEEPALIVE_INTERVAL_MINUTES, maxMachines: settings.maxMachines, settings,
    policies: policies.results.map(policyView), lastRunAt: scheduler?.last_run_at ?? null,
  };
}

export async function saveKeepaliveSettings(env: KeepaliveEnv, value: unknown, dataKey?: string): Promise<KeepaliveOverview> {
  const db = database(env);
  await ensureDatabase(db);
  if (dataKey) await migrateAutomation(env, dataKey);
  let settings: KeepaliveSettings;
  try { settings = validateSettings(value); }
  catch (error) { throw new PanelError(400, 'invalid_keepalive_settings', (error as Error).message); }
  const write = () => db.prepare(`INSERT INTO insb_keepalive_settings
    (id,lease_ttl,lease_name,rotate,rotate_margin_minutes,auto_resume,max_machines,updated_at) VALUES (1,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET lease_ttl=excluded.lease_ttl,lease_name=excluded.lease_name,
      rotate=excluded.rotate,rotate_margin_minutes=excluded.rotate_margin_minutes,
      auto_resume=excluded.auto_resume,max_machines=excluded.max_machines,updated_at=excluded.updated_at`)
    .bind(settings.leaseTtlSeconds, settings.leaseName, Number(settings.rotate),
      settings.rotateMarginMinutes, Number(settings.autoResume), settings.maxMachines, new Date().toISOString()).run();
  try { await write(); }
  catch (error) {
    if (!isMissingMaxMachinesColumn(error)) throw error;
    await addMaxMachinesColumn(db);
    await write();
  }
  return keepaliveOverview(env);
}

export async function saveKeepalive(env: KeepaliveEnv, account: AccountRow, machineId: string, value: unknown, dataKey: string, fetcher?: Fetcher) {
  const db = database(env);
  await ensureDatabase(db);
  let policy: ReturnType<typeof validateSchedule>;
  try { policy = validateSchedule(value); }
  catch (error) { throw new PanelError(400, 'invalid_keepalive', (error as Error).message); }
  const existing = await db.prepare('SELECT * FROM insb_keepalive WHERE machine_id=?').bind(machineId).first<PolicyRow>();
  if (policy.mode === 'off') {
    if (existing) {
      await db.batch([
        db.prepare("UPDATE insb_keepalive SET mode='off',version=version+1,last_error='',last_result='Keepalive turned off',updated_at=? WHERE machine_id=?")
          .bind(new Date().toISOString(), machineId),
        db.prepare("UPDATE insb_keepalive_runtime SET last_kind='off',lease_expires_at='',cooldown_until='',updated_at=? WHERE machine_id=?")
          .bind(new Date().toISOString(), machineId),
      ]);
      // Best effort: hand the machine back to normal idle pausing. The lease
      // belongs to the policy's account, which may not be the selected one.
      try {
        const owner = existing.account_id === account.id ? account : await db.prepare('SELECT * FROM insb_accounts WHERE id=?')
          .bind(existing.account_id).first<AccountRow>();
        if (!owner) throw new PanelError(404, 'account_not_found', 'The keepalive account no longer exists.');
        const key = await decryptKey(owner.key_ciphertext, owner.key_iv, dataKey, owner.id);
        await new Instabox(key, fetcher).releaseLease(machineId, (await keepaliveSettings(db)).leaseName);
        await db.prepare("UPDATE insb_keepalive_runtime SET lease_expires_at='',last_kind='off',updated_at=? WHERE machine_id=?")
          .bind(new Date().toISOString(), machineId).run();
      } catch { /* the lease expires on its own */ }
    }
    return keepaliveOverview(env);
  }
  if (!account.enabled) throw new PanelError(409, 'account_disabled', 'Enable this account first.');
  const apiKey = await decryptKey(account.key_ciphertext, account.key_iv, dataKey, account.id);
  const machine = await new Instabox(apiKey, fetcher).machine(machineId);
  if (['deleted', 'deleting'].includes(machine.state)) throw new PanelError(409, 'invalid_state', 'Keepalive cannot be enabled for a deleted machine.');
  if (existing?.account_id !== account.id && existing?.action_id) {
    const action = await db.prepare('SELECT state FROM insb_actions WHERE id=?').bind(existing.action_id).first<{ state: string }>();
    if (action && ['submitting', 'queued', 'running', 'unknown'].includes(action.state))
      throw new PanelError(409, 'pending_actions', 'Confirm the result of the original account action before switching accounts.');
  }
  await enableAutomation(env, dataKey);
  const settings = await keepaliveSettings(db);
  const saved = await db.prepare(`INSERT INTO insb_keepalive
    (machine_id,account_id,machine_name,mode,timezone,windows_json,updated_at)
    SELECT ?,?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM insb_keepalive WHERE mode<>'off' AND machine_id<>?) < ?
    ON CONFLICT(machine_id) DO UPDATE SET account_id=excluded.account_id,machine_name=excluded.machine_name,
      mode=excluded.mode,timezone=excluded.timezone,windows_json=excluded.windows_json,version=insb_keepalive.version+1,
      last_error='',last_result='Waiting for the next check',updated_at=excluded.updated_at`)
    .bind(machineId, account.id, machine.name, policy.mode, policy.timezone, JSON.stringify(policy.windows),
      new Date().toISOString(), machineId, settings.maxMachines).run();
  if (!saved.meta.changes) {
    throw new PanelError(
      409,
      'keepalive_limit',
      `Keepalive is limited to ${settings.maxMachines} ${settings.maxMachines === 1 ? 'machine' : 'machines'} at once. Raise the limit in Global renewal settings or turn keepalive off on another machine.`,
    );
  }
  return keepaliveOverview(env);
}

/** Drop this machine's active lease now; the next scheduled check will take it again if keepalive stays on. */
export async function releaseKeepalive(env: KeepaliveEnv, account: AccountRow, machineId: string, dataKey: string, fetcher?: Fetcher) {
  const db = database(env);
  await ensureDatabase(db);
  const policy = await db.prepare('SELECT * FROM insb_keepalive WHERE machine_id=?').bind(machineId).first<PolicyRow>();
  if (!policy) throw new PanelError(404, 'keepalive_not_found', 'This machine has no keepalive setting.');
  const owner = policy.account_id === account.id ? account : await db.prepare('SELECT * FROM insb_accounts WHERE id=?')
    .bind(policy.account_id).first<AccountRow>();
  if (!owner) throw new PanelError(404, 'account_not_found', 'The keepalive account no longer exists.');
  const key = await decryptKey(owner.key_ciphertext, owner.key_iv, dataKey, owner.id);
  const settings = await keepaliveSettings(db);
  try { await new Instabox(key, fetcher).releaseLease(machineId, settings.leaseName); }
  catch (error) {
    throw error instanceof PanelError ? error : new PanelError(502, 'lease_release_failed', 'Could not release the lease; it will expire on its own.', true);
  }
  await db.batch([
    db.prepare("UPDATE insb_keepalive SET last_result='Lease released',last_error='' WHERE machine_id=?")
      .bind(machineId),
    db.prepare("UPDATE insb_keepalive_runtime SET lease_expires_at='',last_kind='skip',updated_at=? WHERE machine_id=?")
      .bind(new Date().toISOString(), machineId),
  ]);
  return keepaliveOverview(env);
}

async function stillActive(db: D1Database, row: PolicyRow): Promise<boolean> {
  if (!inKeepaliveWindow({
    mode: row.mode, timezone: row.timezone, windows: JSON.parse(row.windows_json) as TimeWindow[],
  }, Date.now())) return false;
  return Boolean(await db.prepare(`SELECT k.machine_id FROM insb_keepalive k JOIN insb_accounts a ON a.id=k.account_id
    WHERE k.machine_id=? AND k.version=? AND k.mode<>'off' AND a.enabled=1 AND a.deleted_at IS NULL`)
    .bind(row.machine_id, row.version).first());
}

async function saveResult(
  db: D1Database, row: PolicyRow, timestamp: number, state: string, result: string,
  error = '', extra: { kind?: string; leaseExpiresAt?: string | null; runLeft?: number | null; cooldownUntil?: string | null } = {},
) {
  const statements = [
    db.prepare('UPDATE insb_keepalive SET last_checked_at=?,last_state=?,last_result=?,last_error=? WHERE machine_id=? AND version=?')
      .bind(timestamp, state, result, error, row.machine_id, row.version),
  ];
  if (extra.kind !== undefined || extra.leaseExpiresAt !== undefined || extra.runLeft !== undefined || extra.cooldownUntil !== undefined) {
    const runtimeExists = row.last_kind !== null && row.last_kind !== undefined;
    const nextLease = extra.leaseExpiresAt ?? '';
    const nextKind = extra.kind ?? (row.last_kind || '');
    const nextRunLeft = extra.runLeft ?? null;
    const nextCooldown = extra.cooldownUntil ?? '';
    const runtimeChanged = !runtimeExists
      || nextLease !== (row.lease_expires_at || '')
      || nextKind !== (row.last_kind || '')
      || nextRunLeft !== (row.run_left_minutes ?? null)
      || nextCooldown !== (row.cooldown_until || '');
    if (runtimeChanged) {
      statements.push(db.prepare(`INSERT INTO insb_keepalive_runtime
        (machine_id,lease_expires_at,last_kind,run_left_minutes,cooldown_until,updated_at) VALUES (?,?,?,?,?,?)
        ON CONFLICT(machine_id) DO UPDATE SET
          lease_expires_at=excluded.lease_expires_at,
          last_kind=excluded.last_kind,
          run_left_minutes=excluded.run_left_minutes,
          cooldown_until=excluded.cooldown_until,updated_at=excluded.updated_at`)
        .bind(row.machine_id, nextLease, nextKind, nextRunLeft, nextCooldown, new Date(timestamp).toISOString()));
    }
  }
  await db.batch(statements);
}

async function waitOperation(remote: Instabox, operation: UpstreamOperation, timeoutSeconds: number): Promise<UpstreamOperation> {
  let current = operation, spent = 0;
  while (current.state !== 'succeeded' && current.state !== 'failed' && spent < timeoutSeconds) {
    const wait = Math.min(20, timeoutSeconds - spent);
    current = await remote.operation(current.id, wait);
    spent += wait;
  }
  return current;
}

/** Reset the free-plan run timer by suspending and resuming before the cap, so no cooldown starts. */
async function rotateMachine(remote: Instabox, machine: Machine, suffix: string): Promise<{ ok: boolean; seconds?: number; error?: string }> {
  const started = Date.now();
  try {
    const suspended = await waitOperation(remote, await remote.change(machine.id, 'suspend', 'panel-rotate-' + suffix + '-s'), 25);
    if (suspended.state !== 'succeeded') return { ok: false, error: 'Could not suspend the machine for rotation.' };
  } catch (error) {
    return { ok: false, error: error instanceof PanelError ? error.message : 'Could not suspend the machine for rotation.' };
  }
  try {
    const resumed = await waitOperation(remote, await remote.change(machine.id, 'resume', 'panel-rotate-' + suffix + '-r'), 45);
    if (resumed.state !== 'succeeded') return { ok: false, error: 'Machine was suspended for rotation but did not resume; use the panel to resume it.' };
  } catch (error) {
    try {
      const startedAgain = await waitOperation(remote, await remote.change(machine.id, 'start', 'panel-rotate-' + suffix + '-t'), 45);
      if (startedAgain.state !== 'succeeded') throw error;
    } catch {
      return { ok: false, error: 'Machine was suspended for rotation but did not come back; use the panel to start it.' };
    }
  }
  return { ok: true, seconds: Math.max(1, Math.round((Date.now() - started) / 1000)) };
}

async function wakeMachine(remote: Instabox, machine: Machine, suffix: string): Promise<boolean> {
  const attempts: (() => Promise<unknown>)[] = machine.state === 'stopped'
    ? [() => remote.change(machine.id, 'start', 'panel-wake-' + suffix)]
    : [() => remote.wake(machine.id), () => remote.change(machine.id, 'resume', 'panel-wake-' + suffix),
       () => remote.change(machine.id, 'start', 'panel-wake-' + suffix)];
  for (const attempt of attempts) {
    try { await attempt(); return true; } catch { /* try the next wake path */ }
  }
  return false;
}

const cooldownActive = (machine: Machine, now: number) => {
  const until = machine.cooldownUntil ? Date.parse(machine.cooldownUntil) : NaN;
  return Number.isFinite(until) && until > now;
};

async function runPolicy(
  env: KeepaliveEnv, row: PolicyRow, machine: Machine | null, settings: KeepaliveSettings,
  dataKey: string, fetcher: Fetcher | undefined, budget: { rotations: number },
) {
  const db = env.DB, timestamp = Date.now();
  if (!inKeepaliveWindow({
    mode: row.mode, timezone: row.timezone, windows: JSON.parse(row.windows_json) as TimeWindow[],
  }, timestamp)) return;
  if (!machine) {
    await saveResult(db, row, timestamp, '', 'Machine not visible to this account', 'It may have been deleted or moved to another account.');
    return;
  }
  let state = machine.state;
  let runLeft = runLeftMinutes(machine, timestamp);
  let cooldownUntil = cooldownActive(machine, timestamp) ? machine.cooldownUntil : null;

  if (state === 'deleted' || state === 'deleting') {
    await saveResult(db, row, timestamp, state, 'Machine deleted; keepalive is idle', '', { kind: 'skip', runLeft });
    return;
  }

  // 1. Rotation: reset the run timer just before the plan cap, while the machine is healthy.
  let rotated: { ok: boolean; seconds?: number; error?: string } | null = null;
  if (settings.rotate && budget.rotations > 0 && state === 'running' && runLeft !== null &&
      runLeft <= settings.rotateMarginMinutes && !cooldownUntil) {
    budget.rotations--;
    rotated = await rotateMachine(new Instabox(await accountKey(env, row, dataKey), fetcher), machine, crypto.randomUUID().slice(0, 8));
    if (rotated.ok) {
      state = 'running';
      runLeft = null; // A fresh run starts; the next check reads the new timer.
      cooldownUntil = null;
    }
  }

  // 2. Renew the lease. It is the lease, not a resume call, that defeats the idle pause.
  //    Machines paused by hand are woken first, which saves the pointless 409.
  let leaseExpiresAtNext: string | null = null;
  let result = '', error = '', kind: string = 'lease';
  try {
    const remote = new Instabox(await accountKey(env, row, dataKey), fetcher);
    if (settings.autoResume && (state === 'suspended' || state === 'stopped')) {
      const woke = await wakeMachine(remote, machine, crypto.randomUUID().slice(0, 8));
      if (woke) {
        kind = 'wake';
        result = 'Woke the machine; renewing the lease next';
      } else if (kind === 'wake') {
      result = result || 'Machine is waking; the lease will renew on the next check';
    } else if (state === 'stopped') {
        kind = 'skip';
        result = 'Stopped; start it from the panel to enable keepalive';
      } else {
        kind = 'skip';
        result = 'Could not wake the machine; start it from the panel';
        error = 'Wake request failed.';
      }
    }
    if (kind !== 'skip') {
      const lease = await remote.renewLease(row.machine_id, settings.leaseName, settings.leaseTtlSeconds);
      leaseExpiresAtNext = lease.expiresAt;
      const renewed = lease.expiresAt ? 'Lease renewed until ' + new Date(lease.expiresAt).toISOString().replace('T', ' ').slice(0, 16) + ' UTC' : 'Lease renewed';
      result = kind === 'wake' ? (state === 'stopped' ? 'Started the machine and renewed the lease' : 'Woke the machine and renewed the lease') : renewed;
    }
  } catch (failure) {
    const code = failure instanceof PanelError ? failure.code : '';
    if (code === 'machine_cooldown') {
      kind = 'skip';
      result = 'Skipped: platform cooldown' + (cooldownUntil ? ' until ' + cooldownUntil : '');
    } else if (kind !== 'wake' && settings.autoResume && state !== 'running' && ['machine_not_running', 'operation_conflict', 'not_found'].includes(code)) {
      const woke = await wakeMachine(new Instabox(await accountKey(env, row, dataKey), fetcher), machine, crypto.randomUUID().slice(0, 8));
      if (woke) {
        kind = 'wake';
        result = 'Waking the machine; the lease will be renewed on the next check';
        try {
          const lease = await new Instabox(await accountKey(env, row, dataKey), fetcher)
            .renewLease(row.machine_id, settings.leaseName, settings.leaseTtlSeconds);
          leaseExpiresAtNext = lease.expiresAt;
          result = 'Woke the machine and renewed the lease';
        } catch { /* it is transitioning; next tick will renew */ }
      } else {
        kind = 'skip';
        result = 'Could not wake the machine; it may need to be started from the panel';
        error = failure instanceof Error ? failure.message : 'Wake failed.';
      }
    } else if (kind === 'wake') {
      result = result || 'Machine is waking; the lease will renew on the next check';
    } else if (state === 'stopped') {
      kind = 'skip';
      result = 'Stopped; start it from the panel to enable keepalive';
    } else if (state === 'suspended' && !settings.autoResume) {
      kind = 'skip';
      result = 'Suspended; auto-resume is off';
    } else {
      kind = 'skip';
      result = 'Lease was not renewed';
      error = failure instanceof Error ? failure.message : 'Lease request failed.';
    }
  }

  if (rotated?.ok) {
    const note = 'Rotated before the run cap: suspend + resume, backend down ' + rotated.seconds + 's';
    result = result ? note + '; ' + result : note;
  } else if (rotated && !rotated.ok) {
    error = [error, rotated.error].filter(Boolean).join(' ');
  }
  if (rotated?.ok) kind = 'rotation';

  await saveResult(db, row, timestamp, state, result, error, {
    kind, leaseExpiresAt: leaseExpiresAtNext, runLeft, cooldownUntil,
  });
}

async function accountKey(env: KeepaliveEnv, row: PolicyRow, dataKey: string): Promise<string> {
  const account = await env.DB.prepare('SELECT * FROM insb_accounts WHERE id=? AND enabled=1 AND deleted_at IS NULL')
    .bind(row.account_id).first<AccountRow>();
  if (!account) throw new PanelError(409, 'account_disabled', 'The keepalive account is disabled or removed.');
  return decryptKey(account.key_ciphertext, account.key_iv, dataKey, account.id);
}

export async function checkKeepalive(env: KeepaliveEnv, dataKey: string, fetcher?: Fetcher) {
  const settings = await keepaliveSettings(env.DB);
  const policies = await env.DB.prepare(policySelect + ` WHERE k.mode<>'off'
    ORDER BY COALESCE(k.last_checked_at,0), k.machine_id LIMIT ?`).bind(batchSize).all<PolicyRow>();
  if (!policies.results.length) return;

  // A machine detail carries maxRunMinutes, runStartedAt and cooldownUntil. The
  // list endpoint does not guarantee those, and rotation depends on them.
  const clients = new Map<string, Instabox | null>();
  const budget = { rotations: 1 };
  for (const row of policies.results) {
    if (!await stillActive(env.DB, row)) {
      // Keep outside-window and disabled-account policies in the fair rotation
      // instead of selecting them on every tick.
      await env.DB.prepare('UPDATE insb_keepalive SET last_checked_at=? WHERE machine_id=? AND version=?')
        .bind(Date.now(), row.machine_id, row.version).run();
      continue;
    }
    let remote = clients.get(row.account_id);
    if (remote === undefined) {
      const active = await env.DB.prepare('SELECT * FROM insb_accounts WHERE id=? AND enabled=1 AND deleted_at IS NULL')
        .bind(row.account_id).first<AccountRow>();
      remote = active ? new Instabox(await decryptKey(active.key_ciphertext, active.key_iv, dataKey, active.id), fetcher) : null;
      clients.set(row.account_id, remote);
    }
    if (!remote) {
      await saveResult(env.DB, row, Date.now(), '', 'Check skipped', 'The account is disabled or removed.', { kind: 'skip' });
      continue;
    }
    let machine: Machine | null = null;
    try { machine = await remote.machine(row.machine_id); }
    catch (error) {
      await saveResult(env.DB, row, Date.now(), '', 'Check skipped',
        error instanceof PanelError ? error.message : 'The machine could not be read.', { kind: 'skip' });
      continue;
    }
    try { await runPolicy(env, row, machine, settings, dataKey, fetcher, budget); }
    catch (error) {
      await saveResult(env.DB, row, Date.now(), '', 'Check did not finish',
        error instanceof PanelError ? error.message : 'Keepalive check failed; it will retry on the next tick.', { kind: 'skip' });
    }
  }
}
