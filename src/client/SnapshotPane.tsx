import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Archive, Plus, RefreshCw, Trash2, LoaderCircle, Check, CircleAlert } from 'lucide-react';
import { Modal, type MachineRow } from './App';
import { api, ApiError } from './api';
import type { Account } from '../shared/types';
import type { MachineSnapshot, SnapshotOverview, SnapshotRequest } from '../shared/resources';
const labels={pending:'Saving',ready:'Ready',failed:'Failed'};
const requestLabels={submitting:'Submitting',pending:'Saving',succeeded:'Completed',failed:'Failed',unknown:'Result unconfirmed'};
const size=(bytes:number|null)=>bytes===null?'Not included':bytes>=1024**3?(bytes/1024**3).toFixed(2)+' GiB':(bytes/1024**2).toFixed(1)+' MiB';
const errorText=(e:unknown)=>e instanceof Error?e.message:'The request did not complete. Please try again.';
export default function SnapshotPane({account,row,onClose}:{account:Account;row?:MachineRow;onClose:()=>void}) {
  const base='/api/accounts/'+account.id;
  const [data,setData]=useState<SnapshotOverview|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(true),[revision,setRevision]=useState(0);
  const [loadError,setLoadError]=useState('');
  const [all,setAll]=useState(!row),[creating,setCreating]=useState(false),[deleting,setDeleting]=useState<MachineSnapshot|null>(null),[confirm,setConfirm]=useState('');
  const [name,setName]=useState((row?.machine.name||'snapshot').toLowerCase().replace(/[^a-z0-9-]/g,'-').slice(0,35)+'-'+new Date().toISOString().replace(/[-:]/g,'').slice(0,15).toLowerCase());
  const [description,setDescription]=useState(''),[rootOnly,setRootOnly]=useState(false),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false);
  const draft=useRef<string|null>(null),deleteId=useRef<string|null>(null),mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useEffect(()=>{
    let stopped=false,timer:number;const controller=new AbortController();
    const poll=async()=>{
      try{const value=await api<SnapshotOverview>(base+'/snapshots',{signal:controller.signal});if(!stopped){setData(value);setLoadError('');}}
      catch(e){if(!stopped)setLoadError(errorText(e));}
      finally{if(!stopped){setLoading(false);timer=window.setTimeout(poll,document.hidden?30000:5000);}}
    };void poll();return()=>{stopped=true;controller.abort();clearTimeout(timer);};
  },[base,revision]);
  const pending=data?.requests.some(r=>r.type==='create'&&r.machineId===row?.machine.id&&['submitting','pending','unknown'].includes(r.state));
  const canCreate=!!row&&account.enabled&&!row.stale&&!row.machine.operationId&&['running','stopped'].includes(row.machine.state);
  async function run(task:()=>Promise<{request:SnapshotRequest}>) {
    setBusy(true);setError('');
    try{const result=await task();if(!mounted.current)return;
      setRevision(value=>value+1);
      if(result.request.state==='failed'){
        setError(result.request.error||'The snapshot request failed.');setUncertain(false);draft.current=null;deleteId.current=null;return;
      }
      setCreating(false);setDeleting(null);setUncertain(false);draft.current=null;deleteId.current=null;
    }catch(e){if(mounted.current){
      const definite=e instanceof ApiError&&e.status>=400&&e.status<500;
      setError(errorText(e));setUncertain(!definite);if(definite){draft.current=null;deleteId.current=null;}setRevision(value=>value+1);
    }}
    finally{if(mounted.current)setBusy(false);}
  }
  function create(e:FormEvent) {e.preventDefault();draft.current||=crypto.randomUUID();void run(()=>api(base+'/machines/'+row!.machine.id+'/snapshots',{method:'POST',body:{requestId:draft.current,name,description,rootOnly}}));}
  const snapshots=(data?.snapshots||[]).filter(s=>all||s.sourceMachineId===row?.machine.id).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
  const requests=(data?.requests||[]).filter(r=>all||r.machineId===row?.machine.id);
  return <Modal title={(row?row.machine.name:account.label)+' · Snapshots'} onClose={()=>{if(!busy)onClose();}} wide>
    <div className="snapshot-top"><p className="dialog-description">{account.label} · View saved versions, create snapshots or delete old ones.</p><div><button className="button compact" disabled={busy} onClick={()=>setRevision(value=>value+1)}><RefreshCw size={14}/>Refresh</button>{row&&<button className="button primary compact" disabled={busy||!canCreate||pending} onClick={()=>{draft.current=null;setUncertain(false);setCreating(true);setDeleting(null);}}><Plus size={14}/>New snapshot</button>}</div></div>
    <p className="field-help">Snapshot permissions: viewing needs images:read, creating needs images:write, deleting needs images:delete. If permissions are missing, replace the key in the account settings.</p>
    {row&&<label className="checkbox-label snapshot-filter"><input type="checkbox" checked={all} onChange={e=>setAll(e.target.checked)}/>Show all snapshots for this account (including other or removed machines)</label>}
    {row&&!canCreate&&<div className="notice">Creating a snapshot requires the machine to be running or fully stopped, with no other machine operations. Resume a suspended machine first.</div>}
    {error&&<div className="notice error" role="alert">{error}</div>}
    {loadError&&<div className="notice error" role="alert">{loadError}</div>}
    {creating&&<form className="snapshot-form" onSubmit={create}><h3>New snapshot</h3><label>Snapshot name<input autoFocus required pattern={'[a-z0-9][a-z0-9\\x2d]{0,62}'} maxLength={63} value={name} disabled={busy||uncertain} onChange={e=>{setName(e.target.value);draft.current=null;}}/></label><label>Snapshot description<textarea maxLength={2000} value={description} disabled={busy||uncertain} onChange={e=>{setDescription(e.target.value);draft.current=null;}}/></label><label className="checkbox-label"><input type="checkbox" checked={rootOnly} disabled={busy||uncertain} onChange={e=>{setRootOnly(e.target.checked);draft.current=null;}}/>Save system files only, excluding /data</label><p className="field-help">A full snapshot includes /data and credentials in the home directory; memory and running processes are not saved. While creating on a running machine, files briefly freeze and the snapshot is usable when saving finishes.</p><div className="snapshot-form-actions"><button className="button primary" disabled={busy||(!uncertain&&pending)}>{busy?<LoaderCircle size={14} className="spin"/>:<Check size={14}/>} {uncertain?'Retry this submission':'Create snapshot'}</button><button type="button" className="button subtle" disabled={busy} onClick={()=>{setCreating(false);setUncertain(false);}}>Close form</button></div></form>}
    {deleting&&<div className="snapshot-delete"><h3>Delete snapshot "{deleting.name}"?</h3><p>Once deleted, it cannot be used to create machines. Machines already created from it are unaffected.</p><label>Confirm snapshot name<input autoFocus value={confirm} disabled={busy} placeholder={deleting.name} onChange={e=>setConfirm(e.target.value)}/></label><div className="snapshot-form-actions"><button className="button danger" disabled={busy||confirm!==deleting.name} onClick={()=>{deleteId.current||=crypto.randomUUID();void run(()=>api(base+'/snapshots/'+deleting.id,{method:'DELETE',body:{requestId:deleteId.current,confirmName:confirm}}));}}>Delete snapshot</button><button className="button subtle" disabled={busy} onClick={()=>{setDeleting(null);setUncertain(false);}}>Cancel</button></div></div>}
    {loading?<div className="empty"><LoaderCircle className="spin"/>Reading snapshots…</div>:!snapshots.length?<div className="snapshot-empty"><Archive size={28}/><p>No snapshots yet</p></div>:<div className="snapshot-list">{snapshots.map(snapshot=><article key={snapshot.id} className="snapshot-card"><div className="snapshot-card-heading"><strong>{snapshot.name}</strong><span className={'snapshot-state '+snapshot.status}>{labels[snapshot.status]}</span><button className="icon-button" aria-label={'Delete snapshot '+snapshot.name} disabled={busy||data?.requests.some(r=>r.snapshotId===snapshot.id&&r.type==='delete'&&['unknown','submitting'].includes(r.state))} onClick={()=>{setDeleting(snapshot);setCreating(false);setConfirm('');deleteId.current=null;setUncertain(false);}}><Trash2 size={16}/></button></div>{snapshot.description&&<p>{snapshot.description}</p>}<dl><div><dt>Created</dt><dd>{new Date(snapshot.createdAt).toLocaleString('en-GB')}</dd></div><div><dt>Saved scope</dt><dd>{snapshot.dataSizeBytes===null?'System files only':'System files + /data'}</dd></div><div><dt>System / data</dt><dd>{size(snapshot.rootSizeBytes)} / {size(snapshot.dataSizeBytes)}</dd></div><div><dt>Source machine</dt><dd>{snapshot.sourceMachineId}</dd></div><div><dt>Snapshot ID</dt><dd>{snapshot.id}</dd></div></dl>{snapshot.error&&<p className="history-error">{snapshot.error}</p>}</article>)}</div>}
    {!!requests.length&&<section className="snapshot-requests"><h3>Recent snapshot requests</h3>{requests.map(request=><div key={request.id}><span>{['unknown','failed'].includes(request.state)?<CircleAlert size={14}/>:request.state==='succeeded'?<Check size={14}/>:<LoaderCircle size={14} className="spin"/>}</span><div><strong>{request.type==='create'?'Create':'Delete'} · {request.name}</strong><small>{requestLabels[request.state]}{request.error?' · '+request.error:''}</small></div>{request.state==='unknown'&&<button className="button compact" disabled={busy} onClick={()=>void run(()=>api(base+'/snapshot-requests/'+request.id+'/retry',{method:'POST',body:{}}))}>Retry original request</button>}</div>)}</section>}
  </Modal>;
}
