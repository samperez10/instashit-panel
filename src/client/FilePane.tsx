import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowUp, Check, Download, File, Folder, FolderPlus, Home, Link, LoaderCircle, Pencil, RefreshCw, Trash2, Upload, X } from 'lucide-react';
import { api, ApiError } from './api';
import { downloadFile, uploadFile } from './file-api';
import { baseName, fileName, filePath, fileSize, joinPath, maxMultipartBytes, maxUploadBytes, parentPath, type FileEntry, type FileView } from '../shared/files';
import { cleanupUpload, pendingUploads, type PendingUpload } from './multipart-api';
import { Modal, type MachineRow } from './App';
import './files.css';

type Edit = { kind: 'mkdir' | 'rename' | 'delete'; path: string; name: string; directory: boolean; confirm: string };
type UploadItem = { id: number; file: globalThis.File; path: string; parents: boolean; state: 'waiting' | 'sending' | 'done' | 'conflict' | 'failed' | 'uncertain'; percent: number; message: string };
const errorText = (e: unknown) => e instanceof Error ? e.message : 'The request was not completed. Please try again.';
const uncertain = (e: unknown) => !(e instanceof ApiError) || !e.status || e.status >= 500;

export default function FilePane({ row, onClose, onAuthError }: { row: MachineRow; onClose: () => void; onAuthError: (e: unknown) => void }) {
  const [accountId, setAccountId] = useState(row.account.id);
  const [path, setPath] = useState('/data/home'), [address, setAddress] = useState('/data/home');
  const [data, setData] = useState<FileView | null>(null), [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState(''), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [edit, setEdit] = useState<Edit | null>(null), [uploadOpen, setUploadOpen] = useState(false);
  const [destination, setDestination] = useState('/data/home'), [parents, setParents] = useState(false);
  const [selected, setSelected] = useState<globalThis.File[]>([]), [queue, setQueue] = useState<UploadItem[]>([]);
  const [retained, setRetained] = useState<PendingUpload[]>([]);
  const mounted = useRef(true), lock = useRef(false), stop = useRef(false), transfer = useRef<AbortController | null>(null);
  const account = row.sources.find(a => a.id === accountId);
  const base = '/api/accounts/' + accountId + '/machines/' + row.machine.id + '/files';
  useEffect(() => { const refresh = () => setRetained(pendingUploads(base)); refresh(); window.addEventListener('panel-upload-change', refresh); return () => window.removeEventListener('panel-upload-change', refresh); }, [base]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; stop.current = true; transfer.current?.abort(); }; }, []);
  useEffect(() => {
    let stopped = false;
    const controller = new AbortController();
    setLoading(true);
    void api<FileView>(base + '?' + new URLSearchParams({ path }), { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(35000)]) })
      .then(value => { if (!stopped) { setData(value); setAddress(value.path); setLoadError(''); } })
      .catch(e => { if (!stopped) { setLoadError(errorText(e)); onAuthError(e); } })
      .finally(() => { if (!stopped) setLoading(false); });
    return () => { stopped = true; controller.abort(); };
  }, [base, path, revision, onAuthError]);
  useEffect(() => {
    if (!busy) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [busy]);
  const canAct = !!data && !loading && !busy && !loadError && !!account?.enabled;
  function navigate(value: string) {
    if (lock.current) return;
    try { const next = filePath(value); setPath(next); setAddress(next); setData(null); setEdit(null); setLoadError(''); setError(''); setNotice(''); setRevision(v => v + 1); }
    catch (e) { setError(errorText(e)); }
  }
  function selectAccount(id: string) {
    if (lock.current || id === accountId) return;
    setAccountId(id); setData(null); setLoading(true); setLoadError(''); setError(''); setNotice(''); setEdit(null); setUploadOpen(false); setQueue([]); setSelected([]);
  }
  function openEdit(kind: Edit['kind'], entry?: FileEntry) {
    if (!data || !canAct) return;
    try {
      setEdit({ kind, path: entry ? joinPath(data.path, entry.name) : data.path, name: entry?.name || '', directory: entry?.type === 'dir', confirm: '' });
      setError(''); setNotice('');
    } catch (e) { setError(errorText(e)); }
  }
  async function saveEdit(event: FormEvent) {
    event.preventDefault();
    if (!edit || !canAct || lock.current) return;
    let requestPath = base, method = 'POST', body: unknown;
    try {
      if (edit.kind === 'mkdir') { requestPath += '/directory'; body = { path: joinPath(edit.path, fileName(edit.name)) }; }
      else if (edit.kind === 'rename') { method = 'PATCH'; body = { path: edit.path, name: fileName(edit.name) }; }
      else { method = 'DELETE'; body = { path: edit.path, recursive: edit.directory, confirmPath: edit.confirm }; }
    } catch (e) { setError(errorText(e)); return; }
    lock.current = true; setBusy(true); setError(''); setNotice('');
    try {
      await api(requestPath, { method, body });
      if (mounted.current) { setEdit(null); setNotice(edit.kind === 'mkdir' ? 'Folder created.' : edit.kind === 'rename' ? 'Renamed.' : 'Deleted.'); }
    } catch (e) {
      if (mounted.current) { setError(errorText(e) + (uncertain(e) ? ' The result is not confirmed yet. Check the refreshed folder before continuing.' : '')); onAuthError(e); }
    } finally {
      lock.current = false;
      if (mounted.current) { setBusy(false); setRevision(v => v + 1); }
    }
  }
  async function download(path: string) {
    try { await downloadFile(base, path); } catch (e) { setError(errorText(e)); onAuthError(e); }
  }
  function updateItem(id: number, change: Partial<UploadItem>) {
    if (mounted.current) setQueue(items => items.map(item => item.id === id ? { ...item, ...change } : item));
  }
  async function send(items: UploadItem[], overwrite = false) {
    if (lock.current || !account?.enabled) return;
    lock.current = true; stop.current = false; setBusy(true); setError(''); setNotice('');
    try {
      for (const item of items) {
        if (stop.current || !mounted.current) break;
        const controller = new AbortController(); transfer.current = controller;
        updateItem(item.id, { state: 'sending', percent: 0, message: '' });
        try {
          await uploadFile(base, item.file, item.path, item.parents, overwrite, controller.signal, (percent, message) => updateItem(item.id, { percent, message: message || '' }));
          updateItem(item.id, { state: 'done', percent: 100, message: 'Upload complete' });
        } catch (e) {
          const state = e instanceof ApiError && e.code === 'file_exists' ? 'conflict' : uncertain(e) ? 'uncertain' : 'failed';
          updateItem(item.id, { state, message: errorText(e) });
          if (mounted.current) onAuthError(e);
          if (e instanceof ApiError && e.status === 401) stop.current = true;
        } finally { transfer.current = null; }
      }
    } finally {
      lock.current = false;
      if (mounted.current) { setBusy(false); setRevision(v => v + 1); }
    }
  }
  function beginUpload(event: FormEvent) {
    event.preventDefault();
    if (!canAct || !selected.length) return;
    try {
      const folder = filePath(destination);
      if (selected.some(f => f.size > maxMultipartBytes)) throw new Error('Each file can be up to 20 GiB. Please choose again.');
      if (new Set(selected.map(f => f.name)).size !== selected.length) throw new Error('The selection contains duplicate file names. Upload them in batches.');
      const items: UploadItem[] = selected.map((file, id) => ({ id, file, path: joinPath(folder, file.name), parents, state: 'waiting', percent: 0, message: '' }));
      setQueue(items); void send(items);
    } catch (e) { setError(errorText(e)); }
  }
  async function clean(record: PendingUpload) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try {
      await cleanupUpload(record); setNotice('Temporary parts cleaned up. The target file is unaffected.');
      setQueue(items => items.map(item => item.path === record.path && item.file.size === record.size ? { ...item, state: 'waiting', percent: 0, message: '' } : item));
    }
    catch (e) { setError(errorText(e)); onAuthError(e); }
    finally { lock.current = false; if (mounted.current) { setBusy(false); setRevision(v => v + 1); } }
  }
  const current = data?.path || path;
  return <Modal title={row.machine.name + ' · Files'} wide onClose={() => { if (!lock.current) onClose(); }}><div className="file-pane">
    <div className="file-toolbar"><p className="dialog-description">Browse machine files or upload to a specific directory.</p><div>
      <button className="button compact" disabled={loading || busy} onClick={() => setRevision(v => v + 1)}><RefreshCw size={14} className={loading ? 'spin' : ''}/>Refresh</button>
      <button className="button compact" disabled={!canAct || data.type !== 'dir'} onClick={() => openEdit('mkdir')}><FolderPlus size={15}/>New folder</button>
      <button className="button primary compact" disabled={!canAct} onClick={() => { if (!data) return; setUploadOpen(true); if (!queue.length) setDestination(data.type === 'dir' ? data.path : parentPath(data.path)); setEdit(null); }}><Upload size={15}/>Upload files</button>
    </div></div>
    {row.sources.length > 1 ? <label className="file-account">Account<select aria-label="File account" disabled={busy} value={accountId} onChange={e => selectAccount(e.target.value)}>{row.sources.map(a => <option key={a.id} value={a.id} disabled={!a.enabled}>{a.label}</option>)}</select></label> : <p className="field-help">Account: {account?.label || row.account.label}</p>}
    {row.machine.state !== 'running' && <div className="notice">File access requires a running machine. Machines suspended for idleness may resume automatically; otherwise start or resume the machine first.</div>}
    {!account?.enabled && <div className="notice">This account is disabled or removed. Switch to another account.</div>}
    <form className="file-address" onSubmit={e => { e.preventDefault(); navigate(address); }}>
      <button className="icon-button" type="button" title="Home" aria-label="File home" disabled={busy} onClick={() => navigate('/data/home')}><Home size={17}/></button>
      <button className="icon-button" type="button" title="Up one level" aria-label="Parent directory" disabled={busy || current === '/'} onClick={() => navigate(parentPath(current))}><ArrowUp size={17}/></button>
      <input aria-label="File path" value={address} onChange={e => setAddress(e.target.value)} disabled={busy} spellCheck={false}/><button className="button compact" disabled={busy}>Go</button>
    </form>
    {loadError && <div className="notice error" role="alert">{loadError} Refresh or choose another path and try again.</div>}
    {error && <div className="notice error" role="alert">{error}</div>}
    {notice && <div className="notice success" role="status"><Check size={16}/>{notice}</div>}
    {edit && <form className={'file-form' + (edit.kind === 'delete' ? ' file-delete' : '')} onSubmit={saveEdit}>
      <h3>{edit.kind === 'mkdir' ? 'New folder' : edit.kind === 'rename' ? 'Rename' : 'Confirm delete'}</h3><p className="file-target">{edit.path}</p>
      {edit.kind === 'delete' ? <><p>Deletion cannot be undone.{edit.directory ? ' All files and subfolders in the directory will also be deleted.' : ' For a symlink, only the link itself is deleted.'}</p><label>Enter the full path to confirm<input autoFocus value={edit.confirm} disabled={busy} onChange={e => setEdit({ ...edit, confirm: e.target.value })}/></label></> : <label>{edit.kind === 'mkdir' ? 'Folder name' : 'New name'}<input autoFocus required value={edit.name} disabled={busy} onChange={e => setEdit({ ...edit, name: e.target.value })}/></label>}
      <div className="file-buttons"><button className={'button ' + (edit.kind === 'delete' ? 'danger' : 'primary')} disabled={!canAct || (edit.kind === 'delete' && edit.confirm !== edit.path)}>{busy ? 'Working…' : edit.kind === 'mkdir' ? 'Create folder' : edit.kind === 'rename' ? 'Save name' : 'Confirm delete'}</button><button type="button" className="button subtle" disabled={busy} onClick={() => setEdit(null)}>Cancel</button></div>
    </form>}
    {uploadOpen && <section className="file-form file-upload"><div className="file-section-heading"><h3>Upload to a specific directory</h3><button className="icon-button" aria-label="Hide upload" disabled={busy} onClick={() => setUploadOpen(false)}><X size={17}/></button></div>
      <form onSubmit={beginUpload}><label>Destination folder<input required value={destination} disabled={busy || queue.length > 0} placeholder="/data/home/uploads" spellCheck={false} onChange={e => setDestination(e.target.value)}/></label>
        <label>Choose files<input type="file" multiple disabled={busy} onChange={e => { setSelected(Array.from(e.target.files || [])); setQueue([]); setError(''); }}/></label>
        <label className="checkbox-label"><input type="checkbox" checked={parents} disabled={busy || queue.length > 0} onChange={e => setParents(e.target.checked)}/>Create missing folders automatically</label>
        <p className="field-help">Each file can be up to 20 GiB. Files over 95 MiB are split automatically, then merged and verified. Files with the same name need one overwrite confirmation each; after an interruption, reselect the original file to continue.</p>
        <div className="file-buttons"><button className="button primary" disabled={!canAct || !selected.length || queue.length > 0}><Upload size={15}/>Start upload{selected.length > 0 ? ' (' + selected.length + ')' : ''}</button>
          {busy && transfer.current && <button className="button" type="button" onClick={() => { stop.current = true; transfer.current?.abort(); }}>Cancel upload</button>}
          {!!queue.length && !busy && <button className="button subtle" type="button" onClick={() => setQueue([])}>Prepare a new upload</button>}</div>
      </form>
      <div className="file-upload-list" aria-live="polite">{queue.map(item => <article className="file-upload-item" key={item.id}>
        <strong>{item.file.name}<small>{fileSize(item.file.size)}</small></strong><p className="file-target">{item.path}</p>
        <div className="file-upload-status"><span>{item.state === 'sending' ? item.message || (item.percent < 100 ? 'Uploading ' + item.percent + '%' : 'Waiting for the server…') : item.state === 'waiting' ? 'Not uploaded yet' : item.message}</span>
          {!busy && item.state === 'conflict' && <button className="button danger compact" disabled={!canAct} onClick={() => void send([item], true)}>Overwrite</button>}
          {!busy && ['failed', 'uncertain', 'waiting'].includes(item.state) && <button className="button compact" disabled={!canAct} onClick={() => void send([item])}>{item.state === 'waiting' ? 'Upload this file' : item.file.size > maxUploadBytes ? 'Continue upload' : 'Upload again'}</button>}</div>
        {item.state === 'uncertain' && <p className="field-help">Refresh and check the target file before uploading again.</p>}
        {item.state === 'sending' && <progress aria-label={item.file.name + ' upload progress'} max={100} value={item.percent}/>}</article>)}</div>
    </section>}
    {!!retained.length && <section className="file-form file-retained"><h3>Pending uploads</h3><p className="field-help">Select the original file again with the same destination folder to continue. Cleanup only removes temporary parts; if merging is in progress, wait for it to finish.</p>{retained.map(record => <article className="file-upload-item" key={record.id}><strong>{record.name}<small>{fileSize(record.size)}</small></strong><p className="file-target">{record.path}</p><button className="button compact" disabled={busy || !account?.enabled} onClick={() => void clean(record)}>Clean up parts</button></article>)}</section>}
    {loading && <div className="file-loading" role="status"><LoaderCircle size={16} className="spin"/>Reading files…</div>}
    {data && <><div className="file-summary"><span>{data.type === 'dir' ? data.entries.length + ' items' : fileSize(data.size)}</span><code>{data.mode}</code><span>{new Date(data.modTime).toLocaleString('en-GB')}</span></div>
      {data.truncated && <div className="notice">{data.type === 'dir' ? 'Showing the first 5000 items. Enter a full path in the address bar to reach other items.' : 'Previewing the first 256 KiB. Download the file for the full content.'}</div>}
      {data.type === 'dir' ? <div className="file-list">{!data.entries.length && <div className="file-empty"><Folder size={30}/><p>This folder is empty</p></div>}{data.entries.map(entry => {
        let entryPath = ''; try { entryPath = joinPath(data.path, entry.name); } catch { /* Unusual Unix names remain visible but cannot be operated on. */ }
        return <article className="file-row" key={entry.name} data-file={entry.name}>
          <button className="file-open" disabled={!canAct || !entryPath || entry.type === 'other'} onClick={() => navigate(entryPath)}>{entry.type === 'dir' ? <Folder size={20}/> : entry.type === 'symlink' ? <Link size={19}/> : <File size={19}/>}<span><strong>{entry.name}</strong><small>{entry.type === 'dir' ? 'Folder' : entry.type === 'symlink' ? 'Link → ' + entry.target : fileSize(entry.size)} · {entry.mode}</small></span></button>
          <div className="file-row-actions">{entry.type === 'file' && <button className="icon-button" aria-label={'Download ' + entry.name} title="Download" disabled={!canAct || !entryPath} onClick={() => void download(entryPath)}><Download size={16}/></button>}<button className="icon-button" aria-label={'Rename ' + entry.name} title="Rename" disabled={!canAct || !entryPath} onClick={() => openEdit('rename', entry)}><Pencil size={16}/></button><button className="icon-button danger-text" aria-label={'Delete ' + entry.name} title="Delete" disabled={!canAct || !entryPath} onClick={() => openEdit('delete', entry)}><Trash2 size={16}/></button></div>
        </article>;
      })}</div> : data.type === 'file' ? <section className="file-preview"><div className="file-section-heading"><h3>{baseName(data.path)}</h3><button className="button compact" disabled={!canAct} onClick={() => void download(data.path)}><Download size={15}/>Download file</button></div>{data.binary ? <p className="file-empty">Binary file. Download it to view.</p> : <pre tabIndex={0}>{data.content || '(empty file)'}</pre>}</section> : <div className="notice">This path is a special file and cannot be previewed or downloaded.</div>}
    </>}
  </div></Modal>;
}
