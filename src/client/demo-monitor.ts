import type { Account, Machine } from '../shared/types';
import { rangeMinutes, type MachineMetric, type MetricsOverview, type ProcessEntry, type ProcessList } from '../shared/monitor';
import { ApiError } from './api';

function seeded(seed: number) {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

function demoMetrics(machine: Machine, range: string): MetricsOverview {
  const minutes = rangeMinutes(range);
  const count = Math.min(240, Math.max(10, Math.floor(minutes * 2)));
  const stepMs = (minutes * 60_000) / count;
  const now = Date.now();
  const hash = [...machine.id].reduce((sum, ch) => sum + ch.charCodeAt(0) * 31, 7);
  const rand = seeded(hash + minutes);
  const memTotal = machine.spec.memMiB * 1024 * 1024;
  const diskTotal = 20 * 1024 ** 3;
  const diskUsed = Math.round(diskTotal * (0.18 + (hash % 20) * 0.01));

  if (machine.state === 'stopped') {
    return { metrics: [] };
  }

  const metrics: MachineMetric[] = [];
  let cpu = 16 + (hash % 15);
  let memPct = 0.28 + (hash % 12) * 0.015;
  for (let i = 0; i < count; i++) {
    const t = now - (count - 1 - i) * stepMs;
    const wave = Math.sin(i / 6) * 8 + Math.cos(i / 13) * 5;
    cpu = Math.max(2, Math.min(94, cpu * 0.65 + (20 + wave + rand() * 14) * 0.35));
    memPct = Math.max(0.14, Math.min(0.88, memPct + (rand() - 0.48) * 0.015));
    const netIn = Math.round(18_000 + Math.max(0, Math.sin(i / 4) * 95_000) + rand() * 45_000);
    const netOut = Math.round(8_000 + Math.max(0, Math.cos(i / 5) * 42_000) + rand() * 20_000);
    const diskRead = Math.round(4_000 + rand() * 180_000);
    const diskWrite = Math.round(12_000 + rand() * 260_000);
    metrics.push({
      timestamp: new Date(t).toISOString(),
      cpuUsedPct: Number(cpu.toFixed(1)),
      cpuCount: machine.spec.vcpus,
      memUsed: Math.round(memTotal * memPct),
      memTotal,
      diskTotal,
      ...(i === count - 1 && machine.state === 'running' ? { diskUsed } : {}),
      netInBytesPerSec: netIn,
      netOutBytesPerSec: netOut,
      diskReadBytesPerSec: diskRead,
      diskWriteBytesPerSec: diskWrite,
    });
  }

  return {
    metrics,
    ...(machine.state === 'running'
      ? {
          disk: {
            measuredAt: new Date(now - 20_000).toISOString(),
            filesystems: [
              {
                mount: '/data',
                sizeBytes: diskTotal,
                usedBytes: diskUsed,
                availableBytes: diskTotal - diskUsed,
                usedPct: Math.round((diskUsed / diskTotal) * 100),
                inodesUsedPct: 4.2,
                level: 'ok',
              },
              {
                mount: '/',
                sizeBytes: 10 * 1024 ** 3,
                usedBytes: 2.8 * 1024 ** 3,
                availableBytes: 7.2 * 1024 ** 3,
                usedPct: 28,
                inodesUsedPct: 9.1,
                level: 'ok',
              },
            ],
          },
        }
      : {}),
  };
}

function demoProcesses(machine: Machine, includeAll: boolean): ProcessList {
  const base: ProcessEntry[] = [
    { pid: 1, ppid: 0, user: 'root', cpuPercent: 0.1, memPercent: 0.2, elapsedSeconds: 8420, command: '/sbin/init' },
    { pid: 412, ppid: 1, user: 'root', cpuPercent: 0.3, memPercent: 0.4, elapsedSeconds: 8410, command: '/usr/sbin/sshd -D -o ListenAddress=0.0.0.0' },
    { pid: 890, ppid: 1, user: 'dev', cpuPercent: 14.8, memPercent: 9.4, elapsedSeconds: 5120, command: 'node /data/home/workspace/server.mjs --port 3000 --watch' },
    { pid: 1124, ppid: 890, user: 'dev', cpuPercent: 6.2, memPercent: 4.1, elapsedSeconds: 4910, command: '/data/home/workspace/node_modules/.bin/esbuild --service=0.25.0 --ping' },
    { pid: 1402, ppid: 1, user: 'dev', cpuPercent: 3.1, memPercent: 6.8, elapsedSeconds: 3200, command: 'python3 -m uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers 2' },
    { pid: 1688, ppid: 1, user: 'postgres', cpuPercent: 1.4, memPercent: 3.2, elapsedSeconds: 8390, command: '/usr/lib/postgresql/16/bin/postgres -D /data/pgdata -c shared_buffers=256MB' },
    { pid: 2104, ppid: 412, user: 'dev', cpuPercent: 0.2, memPercent: 0.3, elapsedSeconds: 620, command: '-bash' },
  ];
  const kernel: ProcessEntry[] = [
    { pid: 2, ppid: 0, user: 'root', cpuPercent: 0.0, memPercent: 0.0, elapsedSeconds: 8420, command: '[kthreadd]' },
    { pid: 14, ppid: 2, user: 'root', cpuPercent: 0.0, memPercent: 0.0, elapsedSeconds: 8420, command: '[ksoftirqd/0]' },
  ];
  return {
    machineId: machine.id,
    state: machine.state,
    live: machine.state === 'running',
    capturedAt: new Date(Date.now() - (machine.state === 'running' ? 0 : 12 * 60_000)).toISOString(),
    trigger: machine.state === 'running' ? 'request' : machine.state === 'stopped' ? 'stop' : 'suspend',
    truncated: false,
    processes: includeAll ? [...base, ...kernel] : base,
  };
}

export function demoMonitor(url: URL, method: string, accounts: Account[], machines: Record<string, Machine[]>): unknown {
  const match = url.pathname.match(/^\/api\/accounts\/([^/]+)\/machines\/([^/]+)\/(metrics|processes)$/);
  if (!match || method !== 'GET') return undefined;
  const [, accountId, machineId, kind] = match;
  const account = accounts.find(item => item.id === accountId);
  if (!account) throw new ApiError('account_not_found', 'The account does not exist or was removed.', 404);
  if (!account.enabled) throw new ApiError('account_disabled', 'Enable this account first.', 409);
  const machine = (machines[accountId] || []).find(item => item.id === machineId);
  if (!machine) throw new ApiError('not_found', 'Machine not found.', 404);
  if (kind === 'metrics') return demoMetrics(machine, url.searchParams.get('range') || '1h');
  return demoProcesses(machine, url.searchParams.get('all') === 'true' || url.searchParams.get('all') === '1');
}
