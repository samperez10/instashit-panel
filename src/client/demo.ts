import type { Account, Action, Machine, ActionType } from '../shared/types';
import { ApiError } from './api';
import { validateSchedule, validateSettings, KEEPALIVE_DEFAULTS, type KeepaliveOverview, type KeepalivePolicy, type KeepaliveSettings } from '../shared/keepalive';
import type { TelegramStatus } from '../shared/telegram';
import { demoResources } from './demo-resources';
import { demoPorts } from './demo-ports';
import { demoFiles } from './demo-files';
import { demoMonitor } from './demo-monitor';
let telegram: TelegramStatus = { tokenRequired: true, enabled: false, username: '', chatId: '', notifyOffline: false, lastError: '' };
let keepaliveSettings: KeepaliveSettings = { ...KEEPALIVE_DEFAULTS };
const keepalive: KeepaliveOverview = { intervalMinutes: 1, maxMachines: keepaliveSettings.maxMachines, settings: keepaliveSettings, policies: [], lastRunAt: null };
const stamp = () => new Date().toISOString();
const accounts: Account[] = [
  { id: 'demo-main', label: 'Main account', userId: '1001', login: 'darre', email: 'darre@example.com', keySuffix: '4f9a', enabled: true, createdAt: stamp(), updatedAt: stamp() },
  { id: 'demo-lab', label: 'Lab', userId: '1002', login: 'darre-lab', email: 'lab@example.com', keySuffix: '82bc', enabled: true, createdAt: stamp(), updatedAt: stamp() },
];
function machine(id: string, name: string, state: Machine['state'], runStartedMinutesAgo?: number): Machine {
  return { id, name, state, orgId: 'org_personal', operationId: null, revision: 1, autoSuspendAfterSeconds: 1800,
    createdAt: stamp(), updatedAt: stamp(), spec: { vcpus: 4, memMiB: 8192 }, runtime: { ready: state === 'running' },
    maxRunMinutes: state === 'stopped' ? 480 : 120,
    runStartedAt: runStartedMinutesAgo === undefined ? null : new Date(Date.now() - runStartedMinutesAgo * 60000).toISOString(),
    cooldownUntil: null };
}
const machines: Record<string, Machine[]> = {
  'demo-main': [
    machine('m_development', 'development', 'running', 112),
    machine('m_browser', 'browser-agent', 'suspended', 40),
    machine('m_notes', 'personal-workspace', 'running', 15),
  ],
  'demo-lab': [machine('m_experiment', 'experiment', 'stopped'), machine('m_preview', 'web-preview', 'suspended', 20)],
};
const actions: Action[] = [];
const failedAccounts = new Set<string>();
const copy = <T,>(value: T): T => structuredClone(value);
let administrator: { username: string; password: string } | null = null;
let authenticated = false;
const session = () => ({ username: authenticated ? administrator!.username : '', authenticated, setupRequired: !administrator, demo: true });
export async function demoRequest(path: string, options: { method?: string; body?: unknown; signal?: AbortSignal }): Promise<unknown> {
  await new Promise(resolve => setTimeout(resolve, 180));
  if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const url = new URL(path, 'http://demo.local');
  const method = options.method || 'GET';
  const body = options.body as Record<string, any> | undefined;
  if (url.pathname === '/api/session') return session();
  if (url.pathname === '/api/auth/setup' && method === 'POST') {
    if (administrator) throw new ApiError('already_initialized', 'An administrator is already set. Sign in instead.', 409);
    if (!/^[a-zA-Z0-9_.@-]{3,64}$/.test(body?.username || '') || typeof body?.password !== 'string' || body.password.length < 12)
      throw new ApiError('invalid_credentials_format', 'Use a username of at least 3 characters and a demo password of at least 12.', 400);
    administrator = { username: body.username.toLowerCase(), password: body.password }; authenticated = true; return session();
  }
  if (url.pathname === '/api/auth/login' && method === 'POST') {
    if (!administrator) throw new ApiError('setup_required', 'Set up the administrator account first.', 409);
    if (body?.username?.toLowerCase() !== administrator.username || body?.password !== administrator.password)
      throw new ApiError('invalid_credentials', 'Wrong username or password.', 401);
    authenticated = true; return session();
  }
  if (url.pathname === '/api/auth/logout' && method === 'POST') { authenticated = false; return { ok: true }; }
  if (!authenticated) throw new ApiError('authentication_required', 'Sign in as the administrator first.', 401);
  const files = await demoFiles(url, method, options.body, accounts, machines);
  if (files !== undefined) return files;
  const ports = demoPorts(url.pathname, method, body, accounts, machines);
  if (ports !== undefined) return ports;
  const monitor = demoMonitor(url, method, accounts, machines);
  if (monitor !== undefined) return monitor;
  const resource = demoResources(url.pathname, method, body, accounts, machines);
  if (resource !== undefined) return resource;
  if (url.pathname === '/api/keepalive') {
    if (method === 'PUT') {
      keepaliveSettings = validateSettings(body);
      keepalive.settings = keepaliveSettings;
      keepalive.maxMachines = keepaliveSettings.maxMachines;
    }
    return copy(keepalive);
  }
  if (url.pathname === '/api/telegram') {
    if (method === 'PUT') telegram = { ...telegram, enabled: true, tokenRequired: false, username: 'instabox_demo_bot', chatId: body?.chatId || '', notifyOffline: Boolean(body?.notifyOffline) };
    if (method === 'DELETE') { telegram = { ...telegram, enabled: false, tokenRequired: true, username: '', chatId: '', notifyOffline: false }; return { ok: true, warning: '' }; }
    return copy(telegram);
  }
  const keepaliveMatch = url.pathname.match(/^\/api\/accounts\/([^/]+)\/machines\/([^/]+)\/keepalive$/);
  if (keepaliveMatch && method === 'PUT') {
    const policy = validateSchedule(body);
    const machine = machines[keepaliveMatch[1]]?.find(item => item.id === keepaliveMatch[2]);
    if (!machine) throw new ApiError('not_found', 'Machine not found.');
    if (policy.mode !== 'off') {
      const activeOther = keepalive.policies.filter(item => item.mode !== 'off' && item.machineId !== machine.id).length;
      if (activeOther >= keepaliveSettings.maxMachines) {
        throw new ApiError(
          'keepalive_limit',
          `Keepalive is limited to ${keepaliveSettings.maxMachines} ${keepaliveSettings.maxMachines === 1 ? 'machine' : 'machines'} at once. Raise the limit in Global renewal settings or turn keepalive off on another machine.`,
          409,
        );
      }
    }
    keepalive.policies = keepalive.policies.filter(item => item.machineId !== machine.id);
    const row: KeepalivePolicy = { ...policy, accountId: keepaliveMatch[1], machineId: machine.id, machineName: machine.name,
      lastCheckedAt: Date.now(), lastState: machine.state, lastResult: 'Demo mode does not run the scheduler',
      lastError: '', lastKind: 'lease', leaseExpiresAt: new Date(Date.now() + keepaliveSettings.leaseTtlSeconds * 1000).toISOString(),
      runLeftMinutes: 30, cooldownUntil: null };
    keepalive.policies.push(row);
    return copy(keepalive);
  }
  const releaseMatch = url.pathname.match(/^\/api\/accounts\/([^/]+)\/machines\/([^/]+)\/keepalive\/release$/);
  if (releaseMatch && method === 'POST') {
    const row = keepalive.policies.find(item => item.machineId === releaseMatch[2]);
    if (!row) throw new ApiError('keepalive_not_found', 'This machine has no keepalive setting.');
    row.leaseExpiresAt = null; row.lastKind = 'skip'; row.lastResult = 'Lease released';
    return copy(keepalive);
  }
  if (url.pathname === '/api/accounts' && method === 'GET') return { accounts: copy(accounts) };
  if (url.pathname === '/api/accounts' && method === 'POST') {
    if (!body?.apiKey?.startsWith('ibk_demo_')) throw new ApiError('demo_key', 'Demo mode uses the sample key ibk_demo_example.');
    const row: Account = { id: crypto.randomUUID(), label: body.label, userId: crypto.randomUUID(), login: 'demo-user', email: '', keySuffix: body.apiKey.slice(-4), enabled: true, createdAt: stamp(), updatedAt: stamp() };
    accounts.push(row); machines[row.id] = [];
    if (body.apiKey === 'ibk_demo_error') failedAccounts.add(row.id);
    return { account: copy(row) };
  }
  const a = url.pathname.match(/^\/api\/accounts\/([^/]+)$/);
  if (a) {
    const row = accounts.find(x => x.id === a[1]);
    if (!row) throw new ApiError('not_found', 'Account not found.');
    if (method === 'PATCH') {
      if (body?.apiKey && !body.apiKey.startsWith('ibk_demo_')) throw new ApiError('demo_key', 'Demo mode uses ibk_demo_example.');
      if (body?.label) row.label = body.label;
      if (typeof body?.enabled === 'boolean') row.enabled = body.enabled;
      if (body?.apiKey) { row.keySuffix = body.apiKey.slice(-4); failedAccounts.delete(row.id); }
      return { account: copy(row) };
    }
    if (method === 'DELETE') { accounts.splice(accounts.indexOf(row), 1); return { ok: true }; }
  }
  const list = url.pathname.match(/^\/api\/accounts\/([^/]+)\/machines$/);
  if (list) {
    if (failedAccounts.has(list[1])) throw new ApiError('api_key_revoked', 'The API key for this account was revoked. Replace it.');
    return { accountId: list[1], machines: copy(machines[list[1]] || []), checkedAt: stamp() };
  }
  if (url.pathname === '/api/actions') return { actions: copy(actions) };
  const change = url.pathname.match(/^\/api\/accounts\/([^/]+)\/machines\/([^/]+)\/actions$/);
  if (change && body) {
    const old = actions.find(x => x.id === body.requestId);
    if (old) return { action: copy(old) };
    const m = machines[change[1]]?.find(x => x.id === change[2]);
    if (!m) throw new ApiError('not_found', 'Machine not found.');
    const type = body.type as ActionType;
    const record: Action = { id: body.requestId, accountId: change[1], machineId: m.id, machineName: m.name, type,
      source: 'web', state: 'running', operationId: 'op_' + body.requestId, phase: 'waiting_ready', errorCode: null, errorMessage: null,
      processesPreserved: null, createdAt: stamp(), updatedAt: stamp() };
    actions.unshift(record);
    m.state = { suspend: 'suspending', resume: 'resuming', start: 'starting', stop: 'stopping' }[type] as Machine['state'];
    m.operationId = record.operationId;
    setTimeout(() => {
      m.state = type === 'suspend' ? 'suspended' : type === 'stop' ? 'stopped' : 'running';
      m.runtime.ready = m.state === 'running'; m.operationId = null; m.revision++; m.updatedAt = stamp();
      if (m.state === 'running') m.runStartedAt = stamp();
      record.state = 'succeeded'; record.phase = ''; record.updatedAt = stamp();
      record.processesPreserved = type === 'resume' ? true : null;
    }, 1400);
    return { action: copy(record) };
  }
  const getAction = url.pathname.match(/^\/api\/actions\/([^/]+)$/);
  if (getAction) return { action: copy(actions.find(x => x.id === getAction[1])) };
  throw new ApiError('not_found', 'Demo endpoint not found.');
}
