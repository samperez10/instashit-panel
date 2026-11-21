import { useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Activity, ArrowDownUp, CircleAlert, Cpu, Gauge, HardDrive, LoaderCircle, MemoryStick, Pause, Play, RefreshCw, Search,
} from 'lucide-react';
import { api } from './api';
import type { MachineRow } from './App';
import { stateLabels, type Account } from '../shared/types';
import {
  formatBytes, formatDuration, formatRate, metricRanges, type MachineMetric, type MetricRange,
  type MetricsOverview, type ProcessList,
} from '../shared/monitor';
import './monitor.css';

interface Series {
  id: string;
  label: string;
  color: string;
  dashed?: boolean;
  values: (number | null)[];
  format: (value: number) => string;
}

const shortClock = (iso: string) => {
  const d = new Date(iso);
  return Number.isFinite(d.getTime())
    ? d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
    : '';
};

const agoLabel = (iso: string) => {
  const s = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  if (!Number.isFinite(s)) return '';
  return s < 60 ? 'just now' : s < 3600 ? Math.floor(s / 60) + 'm ago' : Math.floor(s / 3600) + 'h ago';
};

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : 'The request did not complete. Try again.';

function MetricChart({
  title,
  timestamps,
  series,
  maxHint,
  yFormat,
  emptyText,
}: {
  title: string;
  timestamps: string[];
  series: Series[];
  maxHint?: number;
  yFormat: (value: number) => string;
  emptyText: string;
}) {
  const gradId = useId();
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const n = timestamps.length;
  const hasData = n > 0 && series.some(s => s.values.some(v => v !== null && Number.isFinite(v)));

  const stats = useMemo(() => {
    const primary = series[0]?.values.filter((v): v is number => v !== null && Number.isFinite(v)) || [];
    if (!primary.length) return null;
    const latest = primary[primary.length - 1];
    const avg = primary.reduce((a, b) => a + b, 0) / primary.length;
    const peak = Math.max(...primary);
    return { latest, avg, peak };
  }, [series]);

  const yMax = useMemo(() => {
    if (maxHint !== undefined && maxHint > 0) return maxHint;
    let max = 0;
    for (const s of series) {
      for (const v of s.values) if (v !== null && v > max) max = v;
    }
    return max > 0 ? max * 1.15 : 1;
  }, [series, maxHint]);

  const W = 480;
  const H = 148;
  const padL = 48;
  const padR = 10;
  const padT = 10;
  const padB = 22;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const xAt = (i: number) => (n <= 1 ? padL + plotW / 2 : padL + (i / (n - 1)) * plotW);
  const yAt = (v: number) => padT + plotH - Math.max(0, Math.min(1, v / yMax)) * plotH;

  const activeIndex = hoverIndex !== null && hoverIndex < n ? hoverIndex : n - 1;
  const readoutTitle = hasData
    ? series
        .map(s => {
          const val = s.values[activeIndex];
          return val !== null && val !== undefined ? s.format(val) : '—';
        })
        .join(' · ')
    : '—';
  const readoutTime = hasData && timestamps[activeIndex] ? shortClock(timestamps[activeIndex]) : '';

  const ariaSummary = hasData && stats
    ? `${title}: latest ${series[0].format(stats.latest)}, average ${series[0].format(stats.avg)}, peak ${series[0].format(stats.peak)}`
    : `${title}: ${emptyText}`;

  const paths = useMemo(() => {
    if (!hasData) return [];
    return series.map(s => {
      const pts: { x: number; y: number }[] = [];
      let line = '';
      for (let i = 0; i < n; i++) {
        const v = s.values[i];
        if (v === null || !Number.isFinite(v)) continue;
        const x = xAt(i);
        const y = yAt(v);
        line += (pts.length === 0 ? 'M' : 'L') + x.toFixed(1) + ',' + y.toFixed(1);
        pts.push({ x, y });
      }
      const area =
        pts.length >= 2 && !s.dashed
          ? `${line} L${pts[pts.length - 1].x.toFixed(1)},${(padT + plotH).toFixed(1)} L${pts[0].x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`
          : '';
      return { ...s, line, area, pts };
    });
  }, [hasData, series, n, yMax]);

  function handlePointer(clientX: number, target: SVGSVGElement) {
    if (n <= 1) return;
    const rect = target.getBoundingClientRect();
    const ratio = (clientX - rect.left) / Math.max(1, rect.width);
    const svgX = ratio * W;
    const idx = Math.round(((svgX - padL) / plotW) * (n - 1));
    setHoverIndex(Math.max(0, Math.min(n - 1, idx)));
  }

  return (
    <article className="chart-card">
      <div className="chart-header">
        <div>
          <h2>{title}</h2>
          <div className="chart-legend">
            {series.map(s => (
              <span className="chart-legend-item" key={s.id} style={{ color: s.color }}>
                <span className={'chart-swatch' + (s.dashed ? ' dashed' : '')} aria-hidden="true" />
                <span>{s.label}</span>
              </span>
            ))}
          </div>
        </div>
        <div className="chart-readout">
          <strong>{readoutTitle}</strong>
          <small>{hoverIndex !== null ? readoutTime : stats ? 'avg ' + series[0].format(stats.avg) + ' · pk ' + series[0].format(stats.peak) : ''}</small>
        </div>
      </div>

      {!hasData ? (
        <div className="chart-empty">{emptyText}</div>
      ) : (
        <div className="chart-frame">
          <svg
            className="chart-svg"
            viewBox={`0 0 ${W} ${H}`}
            role="img"
            aria-label={ariaSummary}
            onPointerMove={e => handlePointer(e.clientX, e.currentTarget)}
            onPointerLeave={() => setHoverIndex(null)}
          >
            <defs>
              {paths.map(p => (
                <linearGradient key={p.id} id={`${gradId}-${p.id}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={p.color} stopOpacity="0.22" />
                  <stop offset="100%" stopColor={p.color} stopOpacity="0.01" />
                </linearGradient>
              ))}
            </defs>

            {[0, 0.5, 1].map(tick => {
              const y = padT + plotH * (1 - tick);
              return (
                <g key={tick}>
                  <line x1={padL} y1={y} x2={W - padR} y2={y} className="chart-grid-line" />
                  <text x={padL - 6} y={y + 3} textAnchor="end" className="chart-axis-text">
                    {yFormat(yMax * tick)}
                  </text>
                </g>
              );
            })}

            {paths.map(p => (
              <g key={p.id}>
                {p.area && <path d={p.area} fill={`url(#${gradId}-${p.id})`} />}
                {p.line && (
                  <path
                    d={p.line}
                    fill="none"
                    stroke={p.color}
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeDasharray={p.dashed ? '5 4' : undefined}
                  />
                )}
              </g>
            ))}

            {hoverIndex !== null && hoverIndex < n && (
              <g>
                <line x1={xAt(hoverIndex)} y1={padT} x2={xAt(hoverIndex)} y2={padT + plotH} className="chart-hover-line" />
                {series.map(s => {
                  const v = s.values[hoverIndex];
                  if (v === null || !Number.isFinite(v)) return null;
                  return <circle key={s.id} cx={xAt(hoverIndex)} cy={yAt(v)} r="3.5" fill={s.color} />;
                })}
              </g>
            )}

            <text x={padL} y={H - 4} textAnchor="start" className="chart-axis-text">
              {shortClock(timestamps[0])}
            </text>
            {n > 2 && (
              <text x={padL + plotW / 2} y={H - 4} textAnchor="middle" className="chart-axis-text">
                {shortClock(timestamps[Math.floor(n / 2)])}
              </text>
            )}
            <text x={W - padR} y={H - 4} textAnchor="end" className="chart-axis-text">
              {shortClock(timestamps[n - 1])}
            </text>
          </svg>
        </div>
      )}
    </article>
  );
}

export default function MonitorPane({
  accounts,
  rows,
  initialAccount,
  initialMachine,
  onFilter,
}: {
  accounts: Account[];
  rows: MachineRow[];
  initialAccount: string;
  initialMachine?: string;
  onFilter: (accountId: string, machineId?: string) => void;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const enabledAccounts = useMemo(() => accounts.filter(a => a.enabled), [accounts]);
  const firstAccount = enabledAccounts.some(a => a.id === initialAccount)
    ? initialAccount
    : enabledAccounts[0]?.id || '';

  const [accountId, setAccountId] = useState(firstAccount);
  const accountRows = useMemo(() => rows.filter(r => r.account.id === accountId), [rows, accountId]);
  const firstMachine = initialMachine && accountRows.some(r => r.machine.id === initialMachine)
    ? initialMachine
    : accountRows[0]?.machine.id || initialMachine || '';

  const [machineId, setMachineId] = useState(firstMachine);
  const [range, setRange] = useState<MetricRange>('1h');
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [revision, setRevision] = useState(0);

  const [metricsData, setMetricsData] = useState<MetricsOverview | null>(null);
  const [metricsLoading, setMetricsLoading] = useState(false);
  const [metricsError, setMetricsError] = useState('');

  const [procData, setProcData] = useState<ProcessList | null>(null);
  const [procLoading, setProcLoading] = useState(false);
  const [procError, setProcError] = useState('');
  const [includeAll, setIncludeAll] = useState(false);
  const [allowSuspendedLoad, setAllowSuspendedLoad] = useState(false);
  const [procSearch, setProcSearch] = useState('');
  const deferredSearch = useDeferredValue(procSearch);
  const [procSort, setProcSort] = useState<'cpu' | 'mem' | 'pid' | 'uptime'>('cpu');
  const [expandedPid, setExpandedPid] = useState<number | null>(null);

  const prevRoute = useRef({ account: initialAccount, machine: initialMachine });
  const onFilterRef = useRef(onFilter);
  onFilterRef.current = onFilter;

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  // Only react to external route changes (e.g. browser Back/Forward or Details -> Monitor).
  useEffect(() => {
    if (initialAccount === prevRoute.current.account && initialMachine === prevRoute.current.machine) return;
    prevRoute.current = { account: initialAccount, machine: initialMachine };
    if (initialAccount !== 'all' && initialAccount && enabledAccounts.some(a => a.id === initialAccount)) {
      setAccountId(initialAccount);
    }
    if (initialMachine !== undefined) {
      setMachineId(initialMachine);
    }
  }, [initialAccount, initialMachine, enabledAccounts]);

  // Fill in a default account/machine once loaded when the URL omits one or points to a removed target.
  useEffect(() => {
    if (!accountId && enabledAccounts.length) {
      const nextAcc = enabledAccounts[0].id;
      prevRoute.current = { account: nextAcc, machine: undefined };
      setAccountId(nextAcc);
      onFilterRef.current(nextAcc);
      return;
    }
    if (accountId && accountRows.length && !accountRows.some(r => r.machine.id === machineId)) {
      const nextMach = accountRows[0].machine.id;
      prevRoute.current = { account: accountId, machine: nextMach };
      setMachineId(nextMach);
      onFilterRef.current(accountId, nextMach);
    }
  }, [accountId, machineId, enabledAccounts, accountRows]);

  function selectAccount(nextAcc: string) {
    if (nextAcc === accountId) return;
    const nextMach = rows.find(r => r.account.id === nextAcc)?.machine.id || '';
    prevRoute.current = { account: nextAcc, machine: nextMach || undefined };
    setAccountId(nextAcc);
    setMachineId(nextMach);
    onFilterRef.current(nextAcc, nextMach || undefined);
  }

  function selectMachine(nextMach: string) {
    if (nextMach === machineId) return;
    prevRoute.current = { account: accountId, machine: nextMach || undefined };
    setMachineId(nextMach);
    onFilterRef.current(accountId, nextMach || undefined);
  }

  useEffect(() => {
    setMetricsData(null);
    setMetricsError('');
    setAllowSuspendedLoad(false);
    setProcData(null);
    setProcError('');
    setExpandedPid(null);
  }, [accountId, machineId]);

  const activeRow = accountRows.find(r => r.machine.id === machineId);
  const machine = activeRow?.machine;
  const canAutoLoadProcesses = Boolean(
    machine && (machine.state === 'running' || machine.state === 'stopped' || allowSuspendedLoad),
  );

  const loadMetrics = useCallback(
    async (signal: AbortSignal) => {
      if (!accountId || !machineId) return;
      setMetricsLoading(true);
      try {
        const data = await api<MetricsOverview>(
          `/api/accounts/${accountId}/machines/${machineId}/metrics?range=${range}`,
          { signal },
        );
        if (!signal.aborted) {
          setMetricsData(data);
          setMetricsError('');
        }
      } catch (error) {
        if (!signal.aborted) setMetricsError(errorText(error));
      } finally {
        if (!signal.aborted) setMetricsLoading(false);
      }
    },
    [accountId, machineId, range],
  );

  const loadProcesses = useCallback(
    async (signal: AbortSignal) => {
      if (!accountId || !machineId || !canAutoLoadProcesses) return;
      setProcLoading(true);
      try {
        const data = await api<ProcessList>(
          `/api/accounts/${accountId}/machines/${machineId}/processes${includeAll ? '?all=true' : ''}`,
          { signal },
        );
        if (!signal.aborted) {
          setProcData(data);
          setProcError('');
        }
      } catch (error) {
        if (!signal.aborted) setProcError(errorText(error));
      } finally {
        if (!signal.aborted) setProcLoading(false);
      }
    },
    [accountId, machineId, includeAll, canAutoLoadProcesses],
  );

  useEffect(() => {
    if (!accountId || !machineId) return;
    const controller = new AbortController();
    void loadMetrics(controller.signal);
    if (canAutoLoadProcesses) void loadProcesses(controller.signal);
    return () => controller.abort();
  }, [accountId, machineId, range, includeAll, canAutoLoadProcesses, revision, loadMetrics, loadProcesses]);

  useEffect(() => {
    if (!autoRefresh || !accountId || !machineId) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) setRevision(v => v + 1);
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, accountId, machineId]);

  const samples: MachineMetric[] = metricsData?.metrics || [];
  const latest = samples.length ? samples[samples.length - 1] : null;
  const timestamps = useMemo(() => samples.map(s => s.timestamp), [samples]);

  const cpuValues = useMemo(() => samples.map(s => s.cpuUsedPct), [samples]);
  const memValues = useMemo(() => samples.map(s => s.memUsed), [samples]);
  const netInValues = useMemo(() => samples.map(s => (s.netInBytesPerSec !== undefined ? s.netInBytesPerSec : null)), [samples]);
  const netOutValues = useMemo(() => samples.map(s => (s.netOutBytesPerSec !== undefined ? s.netOutBytesPerSec : null)), [samples]);
  const diskReadValues = useMemo(() => samples.map(s => (s.diskReadBytesPerSec !== undefined ? s.diskReadBytesPerSec : null)), [samples]);
  const diskWriteValues = useMemo(() => samples.map(s => (s.diskWriteBytesPerSec !== undefined ? s.diskWriteBytesPerSec : null)), [samples]);
  const gpuValues = useMemo(() => samples.map(s => (s.gpuUsedPct !== undefined ? s.gpuUsedPct : null)), [samples]);
  const hasNetwork = samples.some(s => s.netInBytesPerSec !== undefined || s.netOutBytesPerSec !== undefined);
  const hasDiskIo = samples.some(s => s.diskReadBytesPerSec !== undefined || s.diskWriteBytesPerSec !== undefined);
  const hasGpu = samples.some(s => (s.gpuCount ?? 0) > 0 || s.gpuUsedPct !== undefined);

  const memTotal = latest?.memTotal || (machine ? machine.spec.memMiB * 1024 * 1024 : 0);
  const memPct = latest && memTotal > 0 ? Math.min(100, (latest.memUsed / memTotal) * 100) : 0;
  const dataFs = metricsData?.disk?.filesystems.find(fs => fs.mount === '/data') || metricsData?.disk?.filesystems[0];
  const rootFs = metricsData?.disk?.filesystems.find(fs => fs.mount === '/');

  const filteredProcesses = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    const list = (procData?.processes || []).filter(
      p => !q || p.command.toLowerCase().includes(q) || p.user.toLowerCase().includes(q) || String(p.pid).includes(q),
    );
    return [...list].sort((a, b) => {
      if (procSort === 'mem') return b.memPercent - a.memPercent || b.cpuPercent - a.cpuPercent;
      if (procSort === 'pid') return a.pid - b.pid;
      if (procSort === 'uptime') return b.elapsedSeconds - a.elapsedSeconds;
      return b.cpuPercent - a.cpuPercent || b.memPercent - a.memPercent;
    });
  }, [procData, deferredSearch, procSort]);

  const loading = metricsLoading || procLoading;

  return (
    <div className="monitor-page">
      <div className="page-heading">
        <div>
          <div className="monitor-title-row">
            <h1 ref={headingRef} tabIndex={-1}>Monitor</h1>
            {machine && (
              <span className={'state-badge ' + (activeRow?.stale ? 'unknown' : machine.state)}>
                {activeRow?.stale ? 'Stale' : stateLabels[machine.state]}
              </span>
            )}
          </div>
          <p>
            {machine
              ? `${machine.name} · ${machine.spec.vcpus} vCPU · ${machine.spec.memMiB / 1024} GB RAM · 30s host samples`
              : 'Live host metrics and running processes per machine.'}
          </p>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="button"
            aria-pressed={autoRefresh}
            onClick={() => setAutoRefresh(v => !v)}
          >
            {autoRefresh ? <Pause size={14} /> : <Play size={14} />}
            {autoRefresh ? 'Auto: 30s' : 'Paused'}
          </button>
          <button
            type="button"
            className="button primary"
            disabled={loading || !machineId}
            onClick={() => setRevision(v => v + 1)}
          >
            <RefreshCw size={14} className={loading ? 'spin' : ''} />
            Refresh
          </button>
        </div>
      </div>

      {!enabledAccounts.length ? (
        <div className="empty">
          <span className="empty-icon"><Gauge size={26} /></span>
          <h3>No connected accounts</h3>
          <p>Connect an enabled InstaBox account first to inspect machine metrics and processes.</p>
        </div>
      ) : (
        <>
          <section className="monitor-toolbar" aria-label="Monitor target and time range">
            <label>
              Account
              <select
                aria-label="Monitor account"
                value={accountId}
                onChange={e => selectAccount(e.target.value)}
              >
                {enabledAccounts.map(a => (
                  <option key={a.id} value={a.id}>{a.label}</option>
                ))}
              </select>
            </label>
            <label>
              Machine
              <select
                aria-label="Monitor machine"
                value={machineId}
                disabled={!accountRows.length}
                onChange={e => selectMachine(e.target.value)}
              >
                {!accountRows.length && <option value="">No machines</option>}
                {accountRows.map(r => (
                  <option key={r.machine.id} value={r.machine.id}>
                    {r.machine.name} · {stateLabels[r.machine.state]}
                  </option>
                ))}
              </select>
            </label>
            <div className="monitor-range">
              <span className="monitor-range-label">Time window</span>
              <div className="filter-tabs" role="group" aria-label="Metrics time range">
                {metricRanges.map(item => (
                  <button
                    key={item.id}
                    type="button"
                    className={range === item.id ? 'active' : ''}
                    aria-pressed={range === item.id}
                    onClick={() => setRange(item.id)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          </section>

          {!machineId ? (
            <div className="empty">
              <span className="empty-icon"><Gauge size={26} /></span>
              <h3>No machines in this account</h3>
              <p>Select another account or create a machine in the official console.</p>
            </div>
          ) : (
            <>
              {metricsError && (
                <div className="notice error" role="alert">
                  <CircleAlert size={17} />
                  <span>{metricsError}</span>
                </div>
              )}

              {metricsData?.disk?.warning && (
                <div className={'notice ' + (metricsData.disk.warning.level === 'critical' || metricsData.disk.warning.level === 'full' ? 'error' : 'warn')} role="status">
                  <CircleAlert size={17} />
                  <span>{metricsData.disk.warning.message}</span>
                </div>
              )}

              <section className="monitor-kpis" aria-label="Current resource summary">
                <div className="monitor-kpi">
                  <div className="monitor-kpi-head">
                    <span>CPU</span>
                    <Cpu size={14} aria-hidden="true" />
                  </div>
                  <div className="monitor-kpi-value">
                    {latest ? latest.cpuUsedPct.toFixed(1) + '%' : '—'}
                  </div>
                  <div className="monitor-kpi-sub">
                    {latest ? `${latest.cpuCount || machine?.spec.vcpus || 0} vCPU` : 'No recent samples'}
                  </div>
                  <div className="monitor-meter" aria-hidden="true">
                    <div
                      className={'monitor-meter-fill' + (latest && latest.cpuUsedPct >= 90 ? ' danger' : latest && latest.cpuUsedPct >= 75 ? ' warn' : '')}
                      style={{ width: `${latest ? Math.min(100, latest.cpuUsedPct) : 0}%` }}
                    />
                  </div>
                </div>

                <div className="monitor-kpi">
                  <div className="monitor-kpi-head">
                    <span>Memory</span>
                    <MemoryStick size={14} aria-hidden="true" />
                  </div>
                  <div className="monitor-kpi-value">
                    {latest ? formatBytes(latest.memUsed) : '—'}
                  </div>
                  <div className="monitor-kpi-sub">
                    {latest && memTotal > 0 ? `${Math.round(memPct)}% of ${formatBytes(memTotal)}` : 'No recent samples'}
                  </div>
                  <div className="monitor-meter" aria-hidden="true">
                    <div
                      className={'monitor-meter-fill mem' + (memPct >= 90 ? ' danger' : memPct >= 80 ? ' warn' : '')}
                      style={{ width: `${memPct}%` }}
                    />
                  </div>
                </div>

                {hasNetwork && (
                  <div className="monitor-kpi">
                    <div className="monitor-kpi-head">
                      <span>Network</span>
                      <ArrowDownUp size={14} aria-hidden="true" />
                    </div>
                    <div className="monitor-kpi-value">
                      {latest?.netInBytesPerSec !== undefined ? '↓ ' + formatRate(latest.netInBytesPerSec) : '—'}
                    </div>
                    <div className="monitor-kpi-sub">
                      {latest?.netOutBytesPerSec !== undefined ? '↑ ' + formatRate(latest.netOutBytesPerSec) + ' out' : '—'}
                    </div>
                  </div>
                )}

                <div className="monitor-kpi">
                  <div className="monitor-kpi-head">
                    <span>Disk{dataFs ? ` (${dataFs.mount})` : ''}</span>
                    <HardDrive size={14} aria-hidden="true" />
                  </div>
                  <div className="monitor-kpi-value">
                    {dataFs
                      ? formatBytes(dataFs.usedBytes)
                      : latest?.diskUsed !== undefined
                        ? formatBytes(latest.diskUsed)
                        : '—'}
                  </div>
                  <div className="monitor-kpi-sub">
                    {dataFs
                      ? `${Math.round(dataFs.usedPct)}% of ${formatBytes(dataFs.sizeBytes)}` +
                        (rootFs && rootFs.mount !== dataFs.mount ? ` · / ${Math.round(rootFs.usedPct)}%` : '')
                      : latest?.diskTotal
                        ? `Total ${formatBytes(latest.diskTotal)}`
                        : 'Reported while running'}
                  </div>
                  {dataFs && (
                    <div className="monitor-meter" aria-hidden="true">
                      <div
                        className={'monitor-meter-fill' + (dataFs.level === 'critical' || dataFs.level === 'full' ? ' danger' : dataFs.level === 'high' ? ' warn' : '')}
                        style={{ width: `${Math.min(100, dataFs.usedPct)}%` }}
                      />
                    </div>
                  )}
                </div>
              </section>

              <section className="monitor-charts" aria-label="Resource history charts">
                <MetricChart
                  title="CPU utilization"
                  timestamps={timestamps}
                  maxHint={100}
                  yFormat={v => Math.round(v) + '%'}
                  emptyText={machine?.state === 'running' ? 'Waiting for the first 30s sample.' : 'No CPU samples in this window.'}
                  series={[
                    {
                      id: 'cpu',
                      label: 'CPU %',
                      color: 'var(--chart-1)',
                      values: cpuValues,
                      format: v => v.toFixed(1) + '%',
                    },
                  ]}
                />

                <MetricChart
                  title="Memory usage"
                  timestamps={timestamps}
                  maxHint={memTotal > 0 ? memTotal : undefined}
                  yFormat={v => formatBytes(v)}
                  emptyText={machine?.state === 'running' ? 'Waiting for the first 30s sample.' : 'No memory samples in this window.'}
                  series={[
                    {
                      id: 'mem',
                      label: 'Used',
                      color: 'var(--chart-2)',
                      values: memValues,
                      format: v => formatBytes(v),
                    },
                  ]}
                />

                {hasNetwork && (
                  <MetricChart
                    title="Network traffic"
                    timestamps={timestamps}
                    yFormat={v => formatRate(v)}
                    emptyText="Network throughput is not reported for this machine in this window."
                    series={[
                      {
                        id: 'net-in',
                        label: 'In ↓',
                        color: 'var(--chart-1)',
                        values: netInValues,
                        format: v => '↓ ' + formatRate(v),
                      },
                      {
                        id: 'net-out',
                        label: 'Out ↑',
                        color: 'var(--chart-3)',
                        dashed: true,
                        values: netOutValues,
                        format: v => '↑ ' + formatRate(v),
                      },
                    ]}
                  />
                )}

                {hasDiskIo && (
                  <MetricChart
                    title="Disk I/O"
                    timestamps={timestamps}
                    yFormat={v => formatRate(v)}
                    emptyText="Disk throughput is not reported for this machine in this window."
                    series={[
                      {
                        id: 'disk-read',
                        label: 'Read',
                        color: 'var(--chart-2)',
                        values: diskReadValues,
                        format: v => 'R ' + formatRate(v),
                      },
                      {
                        id: 'disk-write',
                        label: 'Write',
                        color: 'var(--chart-4)',
                        dashed: true,
                        values: diskWriteValues,
                        format: v => 'W ' + formatRate(v),
                      },
                    ]}
                  />
                )}

                {hasGpu && (
                  <MetricChart
                    title="GPU utilization"
                    timestamps={timestamps}
                    maxHint={100}
                    yFormat={v => Math.round(v) + '%'}
                    emptyText="No GPU samples in this window."
                    series={[
                      {
                        id: 'gpu',
                        label: 'GPU %',
                        color: 'var(--chart-4)',
                        values: gpuValues,
                        format: v => v.toFixed(1) + '%',
                      },
                    ]}
                  />
                )}
              </section>

              {metricsData?.disk && metricsData.disk.filesystems.length > 0 && (
                <section className="chart-card" aria-label="Filesystem usage">
                  <div className="chart-header">
                    <h2>Filesystems</h2>
                    <div className="chart-readout">
                      <small>Measured {agoLabel(metricsData.disk.measuredAt)}</small>
                    </div>
                  </div>
                  <div className="disk-list">
                    {metricsData.disk.filesystems.map(fs => (
                      <div className="disk-item" key={fs.mount}>
                        <div className="disk-item-head">
                          <strong>{fs.mount}</strong>
                          <span>{formatBytes(fs.usedBytes)} / {formatBytes(fs.sizeBytes)} ({Math.round(fs.usedPct)}%)</span>
                        </div>
                        <div className="monitor-meter" aria-hidden="true">
                          <div
                            className={'monitor-meter-fill' + (fs.level === 'critical' || fs.level === 'full' ? ' danger' : fs.level === 'high' ? ' warn' : '')}
                            style={{ width: `${Math.min(100, fs.usedPct)}%` }}
                          />
                        </div>
                        <small>{formatBytes(fs.availableBytes)} free · {fs.inodesUsedPct.toFixed(1)}% inodes</small>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              <section className="monitor-processes" aria-label="Machine processes">
                <div className="process-header">
                  <div className="process-title">
                    <Activity size={16} aria-hidden="true" />
                    <h2>Processes</h2>
                    {procData && (
                      <>
                        <span className={'state-badge ' + (procData.live ? 'running' : 'suspended')}>
                          {procData.live ? 'Live' : procData.trigger === 'none' ? 'Empty' : 'Snapshot'}
                        </span>
                        <span className="account-pill">{filteredProcesses.length}</span>
                      </>
                    )}
                  </div>
                  {procData?.capturedAt && (
                    <span className="run-left">
                      {procData.live ? 'Updated ' : 'Captured '}
                      {agoLabel(procData.capturedAt)}
                    </span>
                  )}
                </div>

                {!canAutoLoadProcesses ? (
                  <div className="process-state-box">
                    <p>
                      This machine is suspended. Reading processes on an idle-paused machine wakes it automatically.
                    </p>
                    <button
                      type="button"
                      className="button"
                      onClick={() => setAllowSuspendedLoad(true)}
                    >
                      Load processes
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="process-controls">
                      <label className="search-box">
                        <Search size={15} />
                        <input
                          aria-label="Filter processes"
                          placeholder="Filter by command, user, or PID"
                          value={procSearch}
                          onChange={e => setProcSearch(e.target.value)}
                        />
                      </label>
                      <select
                        className="process-sort"
                        aria-label="Sort processes"
                        value={procSort}
                        onChange={e => setProcSort(e.target.value as typeof procSort)}
                      >
                        <option value="cpu">Sort: CPU %</option>
                        <option value="mem">Sort: Memory %</option>
                        <option value="uptime">Sort: Uptime</option>
                        <option value="pid">Sort: PID</option>
                      </select>
                      <label className="checkbox-label">
                        <input
                          type="checkbox"
                          checked={includeAll}
                          onChange={e => setIncludeAll(e.target.checked)}
                        />
                        Kernel threads
                      </label>
                    </div>

                    {procError && (
                      <div className="notice error" style={{ margin: '12px 16px' }} role="alert">
                        <CircleAlert size={16} />
                        <span>{procError}</span>
                      </div>
                    )}

                    {procLoading && !procData ? (
                      <div className="process-state-box" role="status">
                        <LoaderCircle size={22} className="spin" />
                        <p>Loading processes…</p>
                      </div>
                    ) : !filteredProcesses.length ? (
                      <div className="process-state-box">
                        <p>
                          {procData?.processes.length
                            ? 'No processes match that filter.'
                            : 'No process snapshot available yet.'}
                        </p>
                      </div>
                    ) : (
                      <>
                        <div className="process-table-wrap">
                          <table className="process-table">
                            <thead>
                              <tr>
                                <th className="num">PID</th>
                                <th>User</th>
                                <th className="num">CPU</th>
                                <th className="num">Mem</th>
                                <th className="num">Uptime</th>
                                <th>Command</th>
                              </tr>
                            </thead>
                            <tbody>
                              {filteredProcesses.map(proc => {
                                const expanded = expandedPid === proc.pid;
                                return (
                                  <tr key={proc.pid}>
                                    <td className="num">{proc.pid}</td>
                                    <td>{proc.user || '—'}</td>
                                    <td className="num">{proc.cpuPercent.toFixed(1)}%</td>
                                    <td className="num">{proc.memPercent.toFixed(1)}%</td>
                                    <td className="num">{formatDuration(proc.elapsedSeconds)}</td>
                                    <td>
                                      <button
                                        type="button"
                                        className={'process-cmd-btn' + (expanded ? ' expanded' : '')}
                                        aria-expanded={expanded}
                                        onClick={() => setExpandedPid(expanded ? null : proc.pid)}
                                      >
                                        {proc.command}
                                      </button>
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>

                        <div className="process-cards">
                          {filteredProcesses.map(proc => {
                            const expanded = expandedPid === proc.pid;
                            return (
                              <article className="process-card" key={proc.pid}>
                                <div className="process-card-top">
                                  <button
                                    type="button"
                                    className={'process-cmd-btn' + (expanded ? ' expanded' : '')}
                                    aria-expanded={expanded}
                                    onClick={() => setExpandedPid(expanded ? null : proc.pid)}
                                  >
                                    {proc.command}
                                  </button>
                                  <div className="process-card-metrics">
                                    <span className="process-metric-pill">CPU {proc.cpuPercent.toFixed(1)}%</span>
                                    <span className="process-metric-pill">MEM {proc.memPercent.toFixed(1)}%</span>
                                  </div>
                                </div>
                                <div className="process-card-meta">
                                  <span>PID {proc.pid}</span>
                                  <span>{proc.user || '—'}</span>
                                  <span>Up {formatDuration(proc.elapsedSeconds)}</span>
                                </div>
                              </article>
                            );
                          })}
                        </div>
                      </>
                    )}

                    <footer className="process-foot">
                      <span>Tap any command to expand the full line.</span>
                      <span>{procData?.truncated ? 'Output truncated at 900 KB' : `${filteredProcesses.length} shown`}</span>
                    </footer>
                  </>
                )}
              </section>
            </>
          )}
        </>
      )}
    </div>
  );
}
