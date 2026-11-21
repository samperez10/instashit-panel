import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Archive, Check, CircleAlert, Copy, LoaderCircle, Plus, RefreshCw, Search, ShieldAlert, Trash2 } from 'lucide-react';
import { Modal, type MachineRow } from './App';
import { api, ApiError } from './api';
import type { Account } from '../shared/types';
import type { MachineSnapshot, SnapshotOverview, SnapshotRequest } from '../shared/resources';

const labels = { pending: 'Saving', ready: 'Ready', failed: 'Failed' } as const;
const requestLabels = { submitting: 'Submitting', pending: 'Saving', succeeded: 'Done', failed: 'Failed', unknown: 'Unconfirmed' } as const;
const size = (bytes: number | null) => bytes === null ? 'Not included' : bytes >= 1024 ** 3 ? (bytes / 1024 ** 3).toFixed(2) + ' GiB' : (bytes / 1024 ** 2).toFixed(1) + ' MiB';
const errorText = (e: unknown) => e instanceof Error ? e.message : 'The request did not complete. Please try again.';
const slug = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 35) || 'snapshot';
const defaultName = (machine?: string) => slug(machine || 'snapshot') + '-' + new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-').toLowerCase();
const when = (value: string) => new Date(value).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
const ago = (value: string) => {
  const seconds = Math.max(0, Math.round((Date.now() - Date.parse(value)) / 1000));
  if (!Number.isFinite(seconds)) return value;
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return Math.floor(seconds / 60) + 'm ago';
  if (seconds < 86400) return Math.floor(seconds / 3600) + 'h ago';
  return Math.floor(seconds / 86400) + 'd ago';
};

export default function SnapshotLibrary({ accounts, rows, initialAccount, initialMachine, onFilter, notify }: {
  accounts: Account[]; rows: MachineRow[]; initialAccount: string; initialMachine?: string;
  onFilter: (accountId: string, machineId?: string) => void; notify: (text: string, error?: boolean) => void;
}) {
  const enabled = accounts.filter(account => account.enabled);
  const firstAccount = enabled.some(account => account.id === initialAccount) ? initialAccount : enabled[0]?.id || '';
  const [accountId, setAccountId] = useState(firstAccount);
  const [machineId, setMachineId] = useState(initialMachine || '');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<'all' | 'pending' | 'ready' | 'failed'>('all');
  const [sort, setSort] = useState<'newest' | 'oldest' | 'name'>('newest');
  const [data, setData] = useState<SnapshotOverview | null>(null);
  const [loading, setLoading] = useState(Boolean(firstAccount));
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<MachineSnapshot | null>(null);
  const [copied, setCopied] = useState('');
  const base = '/api/accounts/' + accountId;

  // The route owns the filters; when the sidebar or a machine link changes them, follow it.
  useEffect(() => {
    if (initialAccount !== 'all' && initialAccount && initialAccount !== accountId && enabled.some(account => account.id === initialAccount)) {
      setAccountId(initialAccount);
      setMachineId(initialMachine || '');
      setData(null);
      setLoading(true);
    }
  }, [initialAccount, initialMachine]);
  useEffect(() => {
    if (!accountId) return;
    if (initialAccount !== accountId || (initialMachine || '') !== machineId) onFilter(accountId, machineId || undefined);
  }, [accountId, machineId]);
  useEffect(() => {
    if (initialAccount === 'all' || initialAccount === accountId) {
      const next = initialMachine || '';
      if (next !== machineId) setMachineId(next);
    }
  }, [initialAccount, initialMachine, accountId]);
  useEffect(() => {
    if (!accountId && enabled.length) {
      setAccountId(enabled.some(account => account.id === initialAccount) ? initialAccount : enabled[0].id);
      setLoading(true);
    }
  }, [accountId, enabled.length, initialAccount]);

  useEffect(() => {
    if (!accountId) { setData(null); setLoading(false); return; }
    let stopped = false, timer = 0;
    const controller = new AbortController();
    const poll = async () => {
      try {
        const value = await api<SnapshotOverview>(base + '/snapshots', { signal: controller.signal });
        if (stopped) return;
        setData(value); setLoadError(''); setLoading(false);
        const active = value.requests.some(request => ['submitting', 'pending', 'unknown'].includes(request.state)) ||
          value.snapshots.some(snapshot => snapshot.status === 'pending');
        timer = window.setTimeout(poll, document.hidden ? 30000 : active ? 5000 : 60000);
      } catch (failure) {
        if (stopped) return;
        setLoadError(errorText(failure)); setLoading(false);
        timer = window.setTimeout(poll, document.hidden ? 30000 : 15000);
      }
    };
    void poll();
    return () => { stopped = true; controller.abort(); clearTimeout(timer); };
  }, [accountId, revision, base]);

  const machineNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of rows) map.set(row.machine.id, row.machine.name);
    for (const snapshot of data?.snapshots || []) if (!map.has(snapshot.sourceMachineId)) map.set(snapshot.sourceMachineId, snapshot.sourceMachineId);
    return map;
  }, [rows, data]);
  const machineName = (id: string) => machineNames.get(id) || id;
  const accountRows = rows.filter(row => row.account.id === accountId);
  const machineOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of accountRows) map.set(row.machine.id, row.machine.name);
    for (const snapshot of data?.snapshots || []) if (!map.has(snapshot.sourceMachineId)) map.set(snapshot.sourceMachineId, machineName(snapshot.sourceMachineId));
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [rows, data, accountId]);

  const snapshots = (data?.snapshots || [])
    .filter(snapshot => !machineId || snapshot.sourceMachineId === machineId)
    .filter(snapshot => status === 'all' || snapshot.status === status)
    .filter(snapshot => {
      const needle = search.trim().toLowerCase();
      return !needle || [snapshot.name, snapshot.description, snapshot.sourceMachineId, machineName(snapshot.sourceMachineId)].join(' ').toLowerCase().includes(needle);
    })
    .sort((a, b) => sort === 'name' ? a.name.localeCompare(b.name) : sort === 'oldest' ? a.createdAt.localeCompare(b.createdAt) : b.createdAt.localeCompare(a.createdAt));
  const requests = (data?.requests || []).filter(request => !machineId || request.machineId === machineId);
  const activeRequests = requests.filter(request => ['submitting', 'pending', 'unknown'].includes(request.state));
  const deleting = new Set(requests.filter(request => request.type === 'delete' && ['submitting', 'pending', 'unknown'].includes(request.state)).map(request => request.snapshotId));
  const total = snapshots.reduce((sum, snapshot) => sum + snapshot.rootSizeBytes + (snapshot.dataSizeBytes || 0), 0);
  const saving = snapshots.filter(snapshot => snapshot.status === 'pending').length;
  const createDisabled = !accountId || !accountRows.length;

  function changeAccount(id: string) {
    setAccountId(id); setMachineId(''); setData(null); setLoading(true); setLoadError(''); setError('');
    onFilter(id);
  }
  function changeMachine(id: string) {
    setMachineId(id);
    onFilter(accountId, id || undefined);
  }
  async function copyId(id: string) {
    try { await navigator.clipboard.writeText(id); setCopied(id); window.setTimeout(() => setCopied(''), 1600); }
    catch { notify('Could not copy to the clipboard. Select and copy the ID manually.', true); }
  }
  async function retry(request: SnapshotRequest) {
    try {
      await api(base + '/snapshot-requests/' + request.id + '/retry', { method: 'POST', body: {} });
      setRevision(value => value + 1);
      notify('Retrying the original snapshot request.');
    } catch (failure) { setError(errorText(failure)); }
  }

  return <div className="snapshot-page">
    <div className="page-heading">
      <div><h1>Snapshots</h1><p>Saved versions of your machines. Create one before a risky change; delete old ones to free space.</p></div>
      <div className="page-actions">
        <button className="button" disabled={loading} onClick={() => setRevision(value => value + 1)}><RefreshCw size={15} className={loading ? 'spin' : ''}/>Refresh</button>
        <button className="button primary" disabled={createDisabled} title={createDisabled ? 'Connect an enabled account with a machine first.' : undefined} onClick={() => { setError(''); setCreateOpen(true); }}><Plus size={16}/>New snapshot</button>
      </div>
    </div>

    {!enabled.length ? <div className="snapshot-empty"><Archive size={28}/><h3>No snapshot library yet</h3><p>Connect an InstaBox account to create and manage snapshots.</p></div> : <>
      <section className="snapshot-toolbar" aria-label="Snapshot filters">
        <label>Account<select aria-label="Snapshot account" value={accountId} onChange={event => changeAccount(event.target.value)}>{enabled.map(account => <option key={account.id} value={account.id}>{account.label}</option>)}</select></label>
        <label>Machine<select aria-label="Snapshot machine" value={machineId} onChange={event => changeMachine(event.target.value)}><option value="">All machines</option>{machineOptions.map(([id, name]) => <option key={id} value={id}>{name}</option>)}{machineId && !machineOptions.some(([id]) => id === machineId) ? <option value={machineId}>{machineId}</option> : null}</select></label>
        <label>Status<select aria-label="Snapshot status" value={status} onChange={event => setStatus(event.target.value as typeof status)}><option value="all">Any status</option><option value="ready">Ready</option><option value="pending">Saving</option><option value="failed">Failed</option></select></label>
        <label>Sort<select aria-label="Snapshot sort" value={sort} onChange={event => setSort(event.target.value as typeof sort)}><option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="name">Name</option></select></label>
        <label className="search-box snapshot-search"><Search size={15}/><input aria-label="Search snapshots" placeholder="Search snapshots…" value={search} onChange={event => setSearch(event.target.value)}/></label>
      </section>

      <div className="snapshot-summary">
        <span><strong>{snapshots.length}</strong> {snapshots.length === 1 ? 'snapshot' : 'snapshots'}</span>
        <span><strong>{size(total)}</strong> total</span>
        {saving > 0 && <span className="snapshot-summary-live"><LoaderCircle size={13} className="spin"/>{saving} saving</span>}
        {machineId && <button className="text-button" onClick={() => changeMachine('')}>Clear machine filter</button>}
      </div>

      {loadError && <div className="notice error" role="alert"><CircleAlert size={17}/><span>{loadError}</span><button className="text-button" onClick={() => setRevision(value => value + 1)}>Retry</button></div>}
      {error && <div className="notice error" role="alert"><CircleAlert size={17}/><span>{error}</span><button className="text-button" onClick={() => setError('')}>Dismiss</button></div>}
      {data && activeRequests.length > 0 && <section className="snapshot-requests snapshot-pending" aria-label="Snapshot requests in progress">
        <h3>In progress</h3>
        {activeRequests.map(request => <div key={request.id}>
          <span>{request.state === 'unknown' ? <CircleAlert size={14}/> : <LoaderCircle size={14} className="spin"/>}</span>
          <div><strong>{request.type === 'create' ? 'Create' : 'Delete'} · {request.name}</strong><small>{requestLabels[request.state]}{request.error ? ' · ' + request.error : ''}</small></div>
          {request.state === 'unknown' && <button className="button compact" onClick={() => void retry(request)}>Retry original request</button>}
        </div>)}
      </section>}

      {loading ? <div className="snapshot-list" aria-busy="true">{Array.from({ length: 3 }).map((_, index) => <div className="snapshot-card snapshot-skeleton" key={index}><span/><span/><span/></div>)}</div>
        : !snapshots.length ? <div className="snapshot-empty">
          <Archive size={28}/><h3>{data?.snapshots.length ? 'No snapshots match these filters' : 'No snapshots yet'}</h3>
          <p>{data?.snapshots.length ? 'Clear the search or filters to see the rest of the library.' : 'Create a snapshot before a risky update or experiment. It captures the files, not the running processes.'}</p>
          {!accountRows.length && <p className="field-help">This account has no machines to snapshot.</p>}
          {data?.snapshots.length ? <button className="button" onClick={() => { setSearch(''); setStatus('all'); changeMachine(''); }}>Clear filters</button> : <button className="button primary" disabled={!accountRows.length} onClick={() => setCreateOpen(true)}><Plus size={15}/>Create your first snapshot</button>}
        </div>
        : <div className="snapshot-list">{snapshots.map(snapshot => <article className="snapshot-card" key={snapshot.id}>
          <header><div><strong>{snapshot.name}</strong><small>{machineName(snapshot.sourceMachineId)} · <span title={when(snapshot.createdAt)}>{ago(snapshot.createdAt)}</span></small></div><span className={'snapshot-state ' + snapshot.status}>{labels[snapshot.status]}</span></header>
          {snapshot.description && <p>{snapshot.description}</p>}
          <dl className="snapshot-facts">
            <div><dt>Saved scope</dt><dd>{snapshot.dataSizeBytes === null ? 'System files only' : 'System files + /data'}</dd></div>
            <div><dt>Size</dt><dd title={'System ' + size(snapshot.rootSizeBytes) + (snapshot.dataSizeBytes === null ? '' : ' · Data ' + size(snapshot.dataSizeBytes))}>{size(snapshot.rootSizeBytes + (snapshot.dataSizeBytes || 0))}</dd></div>
            <div><dt>Created</dt><dd title={when(snapshot.createdAt)}>{ago(snapshot.createdAt)}</dd></div>
          </dl>
          {snapshot.error && <p className="history-error">{snapshot.error}</p>}
          <footer className="snapshot-card-actions">
            <button className="text-button" onClick={() => void copyId(snapshot.id)}>{copied === snapshot.id ? <Check size={14}/> : <Copy size={14}/>}{copied === snapshot.id ? 'Copied' : 'Copy ID'}</button>
            <button className="text-button danger-text" disabled={deleting.has(snapshot.id)} onClick={() => setDeleteTarget(snapshot)}><Trash2 size={14}/>Delete</button>
          </footer>
        </article>)}</div>}

      <details className="help-disclosure">
        <summary><ShieldAlert size={15}/>Snapshot permissions</summary>
        <p>Viewing requires <code>images:read</code>, creating requires <code>images:write</code>, and deleting requires <code>images:delete</code>. If a request fails with a permission error, replace the key in the account settings.</p>
        <p>Creation needs a machine that is running or fully stopped, with no other operation in progress. A full snapshot includes <code>/data</code> and credentials; memory and running processes are not saved.</p>
      </details>
    </>}

    {createOpen && accountId && <CreateSnapshotDialog accountId={accountId} accountLabel={accounts.find(account => account.id === accountId)?.label || accountId} machines={accountRows} defaultMachine={machineId || accountRows.find(row => ['running', 'stopped'].includes(row.machine.state) && !row.machine.operationId)?.machine.id || accountRows[0]?.machine.id || ''} onClose={() => setCreateOpen(false)} onDone={(message) => { setCreateOpen(false); setRevision(value => value + 1); notify(message); }} />}
    {deleteTarget && <DeleteSnapshotDialog base={base} snapshot={deleteTarget} onClose={() => setDeleteTarget(null)} onDone={() => { setDeleteTarget(null); setRevision(value => value + 1); notify('Snapshot deleted.'); }} />}
  </div>;
}

function CreateSnapshotDialog({ accountId, accountLabel, machines, defaultMachine, onClose, onDone }: {
  accountId: string; accountLabel: string; machines: MachineRow[]; defaultMachine: string; onClose: () => void; onDone: (message: string) => void;
}) {
  const initial = machines.find(row => row.machine.id === defaultMachine) || machines[0];
  const [machineId, setMachineId] = useState(initial?.machine.id || '');
  const [name, setName] = useState(defaultName(initial?.machine.name));
  const [description, setDescription] = useState('');
  const [rootOnly, setRootOnly] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [uncertain, setUncertain] = useState(false);
  const dirty = useRef(false), requestId = useRef<string | null>(null);
  const row = machines.find(item => item.machine.id === machineId);
  const canCreate = Boolean(row && !row.stale && !row.machine.operationId && ['running', 'stopped'].includes(row.machine.state));
  const reason = !row ? 'Choose a machine.' : row.stale ? 'The machine state is stale. Refresh the dashboard first.' : row.machine.operationId ? 'Wait for the current machine operation to finish.' : !['running', 'stopped'].includes(row.machine.state) ? 'The machine must be running or fully stopped.' : '';
  function chooseMachine(id: string) {
    setMachineId(id);
    const next = machines.find(item => item.machine.id === id);
    if (!dirty.current) setName(defaultName(next?.machine.name));
    requestId.current = null; setUncertain(false); setError('');
  }
  async function submit(event: FormEvent) {
    event.preventDefault(); if (!canCreate) return;
    requestId.current ||= crypto.randomUUID();
    setBusy(true); setError('');
    try {
      const result = await api<{ request: SnapshotRequest }>('/api/accounts/' + accountId + '/machines/' + machineId + '/snapshots', {
        method: 'POST', body: { requestId: requestId.current, name, description, rootOnly },
      });
      if (result.request.state === 'failed') { setError(result.request.error || 'The snapshot request failed.'); setUncertain(false); requestId.current = null; return; }
      onDone(result.request.state === 'pending' ? 'Snapshot is saving.' : 'Snapshot created.');
    } catch (failure) {
      const definite = failure instanceof ApiError && failure.status >= 400 && failure.status < 500;
      setError(errorText(failure)); setUncertain(!definite); if (definite) requestId.current = null;
    } finally { setBusy(false); }
  }
  return <Modal title="New snapshot" onClose={() => { if (!busy) onClose(); }}>
    <p className="dialog-description">{accountLabel} · Save the current files before a risky change. Memory and running processes are not included.</p>
    <form className="account-form snapshot-create" onSubmit={submit}>
      <label>Machine<select value={machineId} disabled={busy || uncertain} onChange={event => chooseMachine(event.target.value)}>{machines.map(item => <option key={item.machine.id} value={item.machine.id}>{item.machine.name} · {item.machine.state}</option>)}</select></label>
      <label>Snapshot name<input autoFocus required pattern={'[a-z0-9][a-z0-9\\x2d]{0,62}'} maxLength={63} value={name} disabled={busy || uncertain} onChange={event => { dirty.current = true; setName(event.target.value); requestId.current = null; }}/><small className="field-help">Lowercase letters, digits and hyphens; 1–63 characters.</small></label>
      <label>Description<textarea maxLength={2000} value={description} disabled={busy || uncertain} onChange={event => { setDescription(event.target.value); requestId.current = null; }}/></label>
      <label className="checkbox-label"><input type="checkbox" checked={rootOnly} disabled={busy || uncertain} onChange={event => { setRootOnly(event.target.checked); requestId.current = null; }}/>System files only, excluding /data</label>
      {reason && <div className="notice"><CircleAlert size={16}/><span>{reason}</span></div>}
      {uncertain && <div className="notice"><CircleAlert size={16}/><span>The result is unconfirmed. Retrying reuses the original request.</span></div>}
      {error && <div className="notice error" role="alert">{error}</div>}
      <div className="dialog-footer"><button type="button" className="button subtle" disabled={busy} onClick={onClose}>Cancel</button><button className="button primary" disabled={busy || !canCreate}>{busy ? <LoaderCircle size={15} className="spin"/> : <Archive size={15}/>}{uncertain ? 'Retry submission' : busy ? 'Creating…' : 'Create snapshot'}</button></div>
    </form>
  </Modal>;
}

function DeleteSnapshotDialog({ base, snapshot, onClose, onDone }: { base: string; snapshot: MachineSnapshot; onClose: () => void; onDone: () => void }) {
  const [confirm, setConfirm] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState(''), [uncertain, setUncertain] = useState(false);
  const requestId = useRef<string | null>(null);
  async function erase() {
    requestId.current ||= crypto.randomUUID();
    setBusy(true); setError('');
    try {
      const result = await api<{ request: SnapshotRequest }>(base + '/snapshots/' + snapshot.id, { method: 'DELETE', body: { requestId: requestId.current, confirmName: confirm } });
      if (result.request.state === 'failed') { setError(result.request.error || 'The delete request failed.'); setUncertain(false); requestId.current = null; return; }
      onDone();
    } catch (failure) {
      const definite = failure instanceof ApiError && failure.status >= 400 && failure.status < 500;
      setError(errorText(failure)); setUncertain(!definite); if (definite) requestId.current = null;
    } finally { setBusy(false); }
  }
  return <Modal title={'Delete "' + snapshot.name + '"?'} onClose={() => { if (!busy) onClose(); }}>
    <p className="dialog-description">The snapshot will no longer be available for creating machines. Machines already created from it are unaffected.</p>
    <div className="snapshot-delete">
      <label>Type the snapshot name to confirm<input autoFocus value={confirm} disabled={busy} placeholder={snapshot.name} onChange={event => { setConfirm(event.target.value); requestId.current = null; }}/></label>
      {uncertain && <div className="notice"><CircleAlert size={16}/><span>The result is unconfirmed. Retrying reuses the original request.</span></div>}
      {error && <div className="notice error" role="alert">{error}</div>}
      <div className="snapshot-form-actions"><button className="button danger" disabled={busy || confirm !== snapshot.name} onClick={() => void erase()}>{busy ? <LoaderCircle size={15} className="spin"/> : <Trash2 size={15}/>}{uncertain ? 'Retry delete' : 'Delete snapshot'}</button><button className="button subtle" disabled={busy} onClick={onClose}>Cancel</button></div>
    </div>
  </Modal>;
}
