import {
  rangeMinutes, type DiskWarning, type MachineDisk, type MachineFilesystem, type MachineMetric,
  type MetricsOverview, type ProcessEntry, type ProcessList,
} from '../shared/monitor';
import { PanelError } from './errors';
import type { Instabox } from './instabox';
import { resourceId, type ResourceAccess, type ResourceApp, type ResourceContext } from './resource-context';

const optNum = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const validLevel = (value: unknown): MachineFilesystem['level'] =>
  value === 'high' || value === 'critical' || value === 'full' ? value : 'ok';

export function metricsView(raw: any): MetricsOverview {
  if (!raw || !Array.isArray(raw.metrics))
    throw new PanelError(502, 'invalid_metrics', 'InstaBox returned incomplete metric data. Refresh and try again.');
  const metrics: MachineMetric[] = raw.metrics
    .filter((m: any) => m && typeof m.timestamp === 'string' && Number.isFinite(Date.parse(m.timestamp)))
    .map((m: any): MachineMetric => ({
      timestamp: m.timestamp,
      cpuUsedPct: Math.max(0, Math.min(100, Number(m.cpuUsedPct) || 0)),
      cpuCount: Math.max(0, Number(m.cpuCount) || 0),
      memUsed: Math.max(0, Number(m.memUsed) || 0),
      memTotal: Math.max(0, Number(m.memTotal) || 0),
      diskTotal: Math.max(0, Number(m.diskTotal) || 0),
      ...(optNum(m.diskUsed) !== undefined ? { diskUsed: Math.max(0, Number(m.diskUsed)) } : {}),
      ...(optNum(m.netInBytesPerSec) !== undefined ? { netInBytesPerSec: Math.max(0, Number(m.netInBytesPerSec)) } : {}),
      ...(optNum(m.netOutBytesPerSec) !== undefined ? { netOutBytesPerSec: Math.max(0, Number(m.netOutBytesPerSec)) } : {}),
      ...(optNum(m.diskReadBytesPerSec) !== undefined ? { diskReadBytesPerSec: Math.max(0, Number(m.diskReadBytesPerSec)) } : {}),
      ...(optNum(m.diskWriteBytesPerSec) !== undefined ? { diskWriteBytesPerSec: Math.max(0, Number(m.diskWriteBytesPerSec)) } : {}),
      ...(optNum(m.gpuCount) !== undefined ? { gpuCount: Math.max(0, Number(m.gpuCount)) } : {}),
      ...(optNum(m.gpuUsedPct) !== undefined ? { gpuUsedPct: Math.max(0, Math.min(100, Number(m.gpuUsedPct))) } : {}),
      ...(optNum(m.gpuMemUsed) !== undefined ? { gpuMemUsed: Math.max(0, Number(m.gpuMemUsed)) } : {}),
      ...(optNum(m.gpuMemTotal) !== undefined ? { gpuMemTotal: Math.max(0, Number(m.gpuMemTotal)) } : {}),
    }));

  let disk: MachineDisk | undefined;
  if (raw.disk && typeof raw.disk === 'object' && Array.isArray(raw.disk.filesystems)) {
    const filesystems: MachineFilesystem[] = raw.disk.filesystems
      .filter((fs: any) => fs && typeof fs.mount === 'string')
      .map((fs: any): MachineFilesystem => ({
        mount: String(fs.mount).slice(0, 128),
        sizeBytes: Math.max(0, Number(fs.sizeBytes) || 0),
        usedBytes: Math.max(0, Number(fs.usedBytes) || 0),
        availableBytes: Math.max(0, Number(fs.availableBytes) || 0),
        usedPct: Math.max(0, Math.min(100, Number(fs.usedPct) || 0)),
        inodesUsedPct: Math.max(0, Math.min(100, Number(fs.inodesUsedPct) || 0)),
        level: validLevel(fs.level),
      }));
    const rawWarn = raw.disk.warning;
    const warning: DiskWarning | undefined = rawWarn && typeof rawWarn === 'object' && typeof rawWarn.message === 'string'
      ? {
          mount: String(rawWarn.mount || '').slice(0, 128),
          usedPct: Math.max(0, Math.min(100, Number(rawWarn.usedPct) || 0)),
          level: validLevel(rawWarn.level),
          message: String(rawWarn.message).slice(0, 400),
          ...(rawWarn.noSpace === true ? { noSpace: true } : {}),
        }
      : undefined;
    disk = {
      measuredAt: typeof raw.disk.measuredAt === 'string' ? raw.disk.measuredAt : new Date().toISOString(),
      filesystems,
      ...(warning ? { warning } : {}),
    };
  }
  return { metrics, ...(disk ? { disk } : {}) };
}

export function processListView(raw: any, machineId: string): ProcessList {
  if (!raw || !Array.isArray(raw.processes))
    throw new PanelError(502, 'invalid_processes', 'InstaBox returned incomplete process data. Refresh and try again.');
  const processes: ProcessEntry[] = raw.processes
    .filter((p: any) => p && Number.isFinite(Number(p.pid)))
    .slice(0, 2000)
    .map((p: any): ProcessEntry => ({
      pid: Math.max(0, Math.trunc(Number(p.pid))),
      ppid: Math.max(0, Math.trunc(Number(p.ppid) || 0)),
      user: typeof p.user === 'string' ? p.user.slice(0, 64) : '',
      cpuPercent: Math.max(0, Number(p.cpuPercent) || 0),
      memPercent: Math.max(0, Number(p.memPercent) || 0),
      elapsedSeconds: Math.max(0, Math.trunc(Number(p.elapsedSeconds) || 0)),
      command: typeof p.command === 'string' ? p.command.slice(0, 2000) : '',
    }));
  const trigger = raw.trigger === 'stop' || raw.trigger === 'suspend' || raw.trigger === 'request' ? raw.trigger : 'request';
  return {
    machineId: typeof raw.machineId === 'string' ? raw.machineId : machineId,
    state: typeof raw.state === 'string' ? raw.state : '',
    live: raw.live === true,
    capturedAt: typeof raw.capturedAt === 'string' ? raw.capturedAt : new Date().toISOString(),
    trigger,
    truncated: raw.truncated === true,
    processes,
  };
}

export async function fetchMachineMetrics(remote: Instabox, machineId: string, range?: string): Promise<MetricsOverview> {
  const minutes = rangeMinutes(range);
  const since = new Date(Date.now() - minutes * 60_000).toISOString();
  const query = new URLSearchParams({ since });
  try {
    return metricsView(await remote.request('/v1/machines/' + encodeURIComponent(machineId) + '/metrics?' + query, {}, 15000));
  } catch (error) {
    if (error instanceof PanelError) {
      if (error.code === 'insufficient_scope')
        throw new PanelError(422, error.code, 'Viewing metrics requires the machines:read permission. Check your API key in account settings.');
      if (error.status === 503)
        throw new PanelError(503, error.code, 'Metrics are temporarily unavailable on this host. Try again shortly.', true);
    }
    throw error;
  }
}

export async function fetchMachineProcesses(remote: Instabox, machineId: string, includeAll = false): Promise<ProcessList> {
  const query = includeAll ? '?all=true' : '';
  try {
    return processListView(await remote.request('/v1/machines/' + encodeURIComponent(machineId) + '/processes' + query, {}, 25000), machineId);
  } catch (error) {
    if (error instanceof PanelError) {
      if (error.status === 404) {
        return {
          machineId, state: '', live: false, capturedAt: '', trigger: 'none', truncated: false, processes: [],
        };
      }
      if (error.code === 'insufficient_scope')
        throw new PanelError(422, error.code, 'Viewing processes requires the machines:write permission. Replace the API key in account settings.');
      if (error.status === 502 || error.status === 503)
        throw new PanelError(error.status, error.code, 'Could not read processes from the machine right now. Check that it is running and retry.', true);
    }
    throw error;
  }
}

export function registerMonitorRoutes(app: ResourceApp, access: ResourceAccess) {
  async function context(c: ResourceContext) {
    const machineId = resourceId(c.req.param('machineId'));
    const account = await access.account(c.env.DB, resourceId(c.req.param('id')));
    return { machineId, remote: await access.remote(c.get('identity'), account) };
  }

  app.get('/api/accounts/:id/machines/:machineId/metrics', async c => {
    const { machineId, remote } = await context(c);
    const range = c.req.query('range') || '1h';
    if (!['15m', '1h', '6h', '24h'].includes(range))
      throw new PanelError(400, 'invalid_range', 'Choose a range of 15m, 1h, 6h, or 24h.');
    return c.json(await fetchMachineMetrics(remote, machineId, range));
  });

  app.get('/api/accounts/:id/machines/:machineId/processes', async c => {
    const { machineId, remote } = await context(c);
    const all = c.req.query('all') === 'true' || c.req.query('all') === '1';
    return c.json(await fetchMachineProcesses(remote, machineId, all));
  });
}
