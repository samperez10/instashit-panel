import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, Copy, ExternalLink, LoaderCircle, Network, Pencil, Plus, RefreshCw, Unplug } from 'lucide-react';
import { Modal, type MachineRow } from './App';
import { api, ApiError } from './api';
import { maxPublicPorts, portInputError, publicPortUrl, type PublicPort, type PublicPortOverview } from '../shared/ports';

const errorText = (error: unknown) => error instanceof Error ? error.message : 'The request did not complete. Please try again.';
interface Draft { port: string; name: string; editing: boolean }

export default function PortPane({ row, onClose, onAuthError }: { row: MachineRow; onClose: () => void; onAuthError: (error: unknown) => void }) {
  const [accountId, setAccountId] = useState(row.account.id);
  const account = row.sources.find(a => a.id === accountId);
  const base = '/api/accounts/' + accountId + '/machines/' + row.machine.id + '/ports';
  const [data, setData] = useState<PublicPortOverview | null>(null);
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [revision, setRevision] = useState(0);
  const [loadError, setLoadError] = useState(''), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null), [removing, setRemoving] = useState<PublicPort | null>(null);
  const mounted = useRef(true), mutationLock = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (busy) return;
    let stopped = false;
    const controller = new AbortController();
    setLoading(true);
    void api<PublicPortOverview>(base, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]) })
      .then(value => { if (!stopped) { setData(value); setLoadError(''); } })
      .catch(error => { if (!stopped) { setLoadError(errorText(error)); onAuthError(error); } })
      .finally(() => { if (!stopped) setLoading(false); });
    return () => { stopped = true; controller.abort(); };
  }, [base, revision, busy, onAuthError]);

  const canChange = !!data && !loading && !busy && !loadError && !!account?.enabled;
  const canPublish = canChange && data.enabled;
  function selectAccount(id: string) {
    setAccountId(id); setData(null); setLoading(true); setDraft(null); setRemoving(null); setError(''); setNotice(''); setLoadError('');
  }
  async function run(task: () => Promise<unknown>, success: string) {
    if (mutationLock.current) return;
    mutationLock.current = true; setBusy(true); setError(''); setNotice('');
    try {
      await task();
      if (mounted.current) { setDraft(null); setRemoving(null); setNotice(success); }
    } catch (error) {
      if (mounted.current) {
        const uncertain = !(error instanceof ApiError) || !error.status || error.status >= 500;
        setError(errorText(error) + (uncertain ? ' The result is not confirmed yet. Check the refreshed port list before continuing.' : ''));
        onAuthError(error);
      }
    } finally {
      mutationLock.current = false;
      if (mounted.current) { setBusy(false); setRevision(value => value + 1); }
    }
  }
  function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || !canPublish) return;
    const port = Number(draft.port), name = draft.name.trim() || 'Port ' + port;
    const error = portInputError(port, name);
    if (error) { setError(error); return; }
    if (!draft.editing && data?.ports.some(p => p.port === port)) { setError('This port is already public. Use the rename button in the list.'); return; }
    void run(() => api(base, { method: 'POST', body: { port, name } }), draft.editing ? 'Port name saved. The address is unchanged.' : 'Port published.');
  }
  async function copy(url: string) {
    try { await navigator.clipboard.writeText(url); if (mounted.current) { setNotice('Address copied.'); setError(''); } }
    catch { if (mounted.current) setError('Could not copy automatically. Select the address below to copy it.'); }
  }

  return <Modal title={row.machine.name + ' · Port forwarding'} onClose={() => { if (!mutationLock.current) onClose(); }} wide><div className="port-pane">
    <div className="port-toolbar"><p className="dialog-description">Give HTTP services on the machine a public HTTPS address: publish ports, rename them or stop forwarding.</p><div>
      <button className="button compact" disabled={busy || loading} onClick={() => setRevision(v => v + 1)}><RefreshCw size={14} className={loading ? 'spin' : ''}/>Refresh</button>
      <button className="button primary compact" disabled={!canPublish || data.ports.length >= maxPublicPorts} onClick={() => { setDraft({ port: '', name: '', editing: false }); setRemoving(null); setError(''); setNotice(''); }}><Plus size={14}/>Publish port</button>
    </div></div>
    {row.sources.length > 1 ? <label className="port-account">Account<select aria-label="Port account" value={accountId} disabled={busy} onChange={e => selectAccount(e.target.value)}>{row.sources.map(a => <option value={a.id} key={a.id} disabled={!a.enabled}>{a.label}</option>)}</select></label> : <p className="field-help">Account: {account?.label || row.account.label}</p>}
    <p className="field-help">Viewing requires machines:read; changes require machines:write. Up to 16 ports per machine, from 1024 to 65535; 5901, 6768 and platform control ports are reserved.</p>
    <div className="notice">Anyone with the link can reach a public address, so add login protection in your service. Publishing a port does not start the service and does not provide general TCP/UDP forwarding.</div>
    {row.machine.state !== 'running' && <div className="notice">The machine is not running. The forwarding config is kept, and the address returns once the machine runs and the service on the port starts.</div>}
    {!account?.enabled && <div className="notice">The account is disabled or removed. Re-enable it or switch accounts.</div>}
    {data && !data.enabled && <div className="notice">The platform has not enabled public ports, so ports cannot be published yet.</div>}
    {data && data.ports.length >= maxPublicPorts && <p className="field-help">The limit of 16 public ports is reached. Rename or remove an existing port.</p>}
    {loadError && <div className="notice error" role="alert">{loadError} The list may be out of date. Refresh before making changes.</div>}
    {error && <div className="notice error" role="alert">{error}</div>}
    {notice && <div className="notice success" role="status"><Check size={16}/>{notice}</div>}
    {draft && <form className="port-form" onSubmit={save}>
      <h3>{draft.editing ? 'Rename port' : 'Publish port'}</h3>
      <div className="port-fields"><label>Port number<input autoFocus={!draft.editing} type="number" min={1024} max={65535} step={1} required value={draft.port} disabled={busy || draft.editing} onChange={e => setDraft({ ...draft, port: e.target.value })} placeholder="e.g. 3000"/></label>
        <label>Port name (optional)<input autoFocus={draft.editing} value={draft.name} maxLength={100} disabled={busy} onChange={e => setDraft({ ...draft, name: e.target.value })} placeholder="e.g. dev preview"/></label></div>
      <p className="field-help">{draft.editing ? 'Renaming keeps the current address. To change the port, publish a new port, then remove the old one.' : 'Enter the port of an HTTP service already running on the machine. If the name is left blank, "Port" plus the number is used.'}</p>
      <div className="port-form-actions"><button className="button primary" disabled={!canPublish}>{busy ? <LoaderCircle size={15} className="spin"/> : <Check size={15}/>} {draft.editing ? 'Save name' : 'Publish'}</button><button type="button" className="button subtle" disabled={busy} onClick={() => setDraft(null)}>Cancel</button></div>
    </form>}
    {removing && <div className="port-remove">
      <h3>Remove port forwarding for {removing.port}?</h3><p>The public address for "{removing.name || 'Port ' + removing.port}" will stop working and existing connections will close. The service on the machine keeps running.</p>
      <div className="port-form-actions"><button className="button danger" disabled={!canChange} onClick={() => void run(() => api(base + '/' + removing.port, { method: 'DELETE', body: { confirmPort: removing.port, portId: removing.id } }), 'Port forwarding removed.')}>Remove forwarding</button><button className="button subtle" disabled={busy} onClick={() => setRemoving(null)}>Keep forwarding</button></div>
    </div>}
    {loading && <div className="port-loading" role="status"><LoaderCircle size={16} className="spin"/>Reading ports…</div>}
    {data && <div className="port-count">{data.ports.length} of {maxPublicPorts} ports public</div>}
    {data && !data.ports.length ? <div className="port-empty"><Network size={28}/><p>No public ports yet</p></div> : <div className="port-list">{data?.ports.map(port => {
      const url = data.enabled ? publicPortUrl(port.url) : '';
      return <article className="port-card" key={port.id}>
        <div className="port-card-heading"><span className="port-number">{port.port}</span><strong>{port.name || 'Port ' + port.port}</strong><div>
          <button className="icon-button" aria-label={'Rename port ' + port.port} title="Rename" disabled={!canPublish} onClick={() => { setDraft({ port: String(port.port), name: port.name, editing: true }); setRemoving(null); setError(''); }}><Pencil size={16}/></button>
          <button className="icon-button danger-text" aria-label={'Remove forwarding for port ' + port.port} title="Remove forwarding" disabled={!canChange} onClick={() => { setRemoving(port); setDraft(null); setError(''); }}><Unplug size={16}/></button>
        </div></div>
        {url ? <div className="port-address"><a href={url} target="_blank" rel="noopener noreferrer">{url}<ExternalLink size={13}/></a><button className="icon-button" aria-label={'Copy address for port ' + port.port} title="Copy address" onClick={() => void copy(url)}><Copy size={15}/></button></div> : <p className="field-help">Address unavailable</p>}
        <small>Published: {new Date(port.createdAt).toLocaleString('en-GB')}</small>
      </article>;
    })}</div>}
  </div></Modal>;
}
