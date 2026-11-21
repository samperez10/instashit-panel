export type MetricRange = '15m' | '1h' | '6h' | '24h';

export const metricRanges: { id: MetricRange; label: string; minutes: number }[] = [
  { id: '15m', label: '15m', minutes: 15 },
  { id: '1h', label: '1h', minutes: 60 },
  { id: '6h', label: '6h', minutes: 360 },
  { id: '24h', label: '24h', minutes: 1440 },
];

export interface MachineMetric {
  timestamp: string;
  cpuUsedPct: number;
  cpuCount: number;
  memUsed: number;
  memTotal: number;
  diskTotal: number;
  diskUsed?: number;
  netInBytesPerSec?: number;
  netOutBytesPerSec?: number;
  diskReadBytesPerSec?: number;
  diskWriteBytesPerSec?: number;
  gpuCount?: number;
  gpuUsedPct?: number;
  gpuMemUsed?: number;
  gpuMemTotal?: number;
}

export interface MachineFilesystem {
  mount: string;
  sizeBytes: number;
  usedBytes: number;
  availableBytes: number;
  usedPct: number;
  inodesUsedPct: number;
  level: 'ok' | 'high' | 'critical' | 'full';
}

export interface DiskWarning {
  mount: string;
  usedPct: number;
  level: 'ok' | 'high' | 'critical' | 'full';
  message: string;
  noSpace?: boolean;
}

export interface MachineDisk {
  measuredAt: string;
  filesystems: MachineFilesystem[];
  warning?: DiskWarning;
}

export interface MetricsOverview {
  metrics: MachineMetric[];
  disk?: MachineDisk;
}

export interface ProcessEntry {
  pid: number;
  ppid: number;
  user: string;
  cpuPercent: number;
  memPercent: number;
  elapsedSeconds: number;
  command: string;
}

export interface ProcessList {
  machineId: string;
  state: string;
  live: boolean;
  capturedAt: string;
  trigger: 'request' | 'stop' | 'suspend' | 'none';
  truncated: boolean;
  processes: ProcessEntry[];
}

export function rangeMinutes(range: string | undefined): number {
  return metricRanges.find(item => item.id === range)?.minutes ?? 60;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(bytes >= 10 * 1024 ** 3 ? 1 : 2) + ' GB';
  if (bytes >= 1024 ** 2) return (bytes / 1024 ** 2).toFixed(bytes >= 100 * 1024 ** 2 ? 0 : 1) + ' MB';
  if (bytes >= 1024) return (bytes / 1024).toFixed(0) + ' KB';
  return Math.round(bytes) + ' B';
}

export function formatRate(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 B/s';
  if (bytesPerSec >= 1024 ** 2) return (bytesPerSec / 1024 ** 2).toFixed(bytesPerSec >= 10 * 1024 ** 2 ? 1 : 2) + ' MB/s';
  if (bytesPerSec >= 1024) return (bytesPerSec / 1024).toFixed(bytesPerSec >= 100 * 1024 ? 0 : 1) + ' KB/s';
  return Math.round(bytesPerSec) + ' B/s';
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0s';
  const s = Math.floor(seconds);
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  if (m < 60) return m + 'm ' + (s % 60) + 's';
  const h = Math.floor(m / 60);
  if (h < 24) return h + 'h ' + (m % 60) + 'm';
  const d = Math.floor(h / 24);
  return d + 'd ' + (h % 24) + 'h';
}
