import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode, type FormEvent } from 'react';
import { Activity, Archive, FolderOpen, Monitor, Moon, Sun, Network, ArrowUpRight, Box, Check, ChevronRight, CircleAlert, Clock3, Ellipsis, HeartPulse, Layers3, LoaderCircle, LogOut, Pause, Play, Plus, RefreshCw, Search, Send, Server, ShieldCheck, Square, TerminalSquare, X } from 'lucide-react';
import { api, ApiError, concurrent, isDemo } from './api';
import { actionLabels, actionSourceLabels, stateLabels, type Account, type AccountMachines, type Action, type ActionType, type Machine, type Session } from '../shared/types';
import AuthScreen from './AuthScreen';
import KeepaliveForm from './KeepaliveForm';
import TelegramForm from './TelegramForm';
import { KEEPALIVE_DEFAULTS, runLeftMinutes, type KeepaliveOverview } from '../shared/keepalive';
import { usePanelRoute } from './usePanelRoute';
import { useTheme } from './theme';
import { useTerminalWindows } from './useTerminalWindows';
import TerminalDock from './TerminalDock';
const TerminalPane = lazy(() => import('./TerminalPane'));
const DesktopPane = lazy(() => import('./DesktopPane'));
const SnapshotLibrary = lazy(() => import('./SnapshotPane'));
const PortPane = lazy(() => import('./PortPane'));
const FilePane = lazy(() => import('./FilePane'));

interface Snapshot extends Partial<AccountMachines> { error?: string; failures?: number; retryAt?: number }
export interface MachineRow { machine: Machine; account: Account; sources: Account[]; checkedAt: string; stale: boolean }
const pending = (a: Action) => ['submitting', 'queued', 'running'].includes(a.state);
const unresolved = (a: Action) => pending(a) || a.state === 'unknown';
const message = (e: unknown) => e instanceof Error ? e.message : 'The request did not complete. Try again.';
const when = (value: string | number) => new Date(value).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
const ago = (value?: string) => {
  if (!value) return 'Not checked yet';
  const s = Math.max(0, Math.floor((Date.now() - Date.parse(value)) / 1000));
  return s < 5 ? 'just now' : s < 60 ? s + 's ago' : Math.floor(s / 60) + 'm ago';
};
function merge(rows: Action[], next: Action) {
  const old = rows.find(a => a.id === next.id);
  if (old && !unresolved(old) && unresolved(next)) return rows;
  return [next, ...rows.filter(a => a.id !== next.id)].sort((a,b) => b.createdAt.localeCompare(a.createdAt));
}
export function Modal({ title, children, onClose, wide = false }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  const titleId=useId();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const el=ref.current; el?.showModal(); return () => el?.close(); }, []);
  return <dialog ref={ref} aria-labelledby={titleId} className={'modal ' + (wide ? 'modal-wide' : '')} onCancel={e => { e.preventDefault(); onClose(); }}>
    <div className="modal-heading"><h2 id={titleId}>{title}</h2><button className="icon-button" aria-label="Close" onClick={onClose}><X size={20}/></button></div>{children}
  </dialog>;
}
function AccountForm({ current, close, saved }: { current: Account | null; close: () => void; saved: () => Promise<void> }) {
  const [label,setLabel]=useState(current?.label||''), [key,setKey]=useState(''), [enabled,setEnabled]=useState(current?.enabled??true);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[remove,setRemove]=useState(false);
  async function save(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError('');
    try { await api(current?'/api/accounts/'+current.id:'/api/accounts',{method:current?'PATCH':'POST',body:{label,enabled,...(!current||key?{apiKey:key}:{})}});setKey('');await saved();close(); }
    catch(e){setError(message(e));}finally{setBusy(false);}
  }
  async function erase() {
    setBusy(true);setError('');
    try{await api('/api/accounts/'+current!.id,{method:'DELETE',body:{}});await saved();close();}catch(e){setError(message(e));}finally{setBusy(false);}
  }
  return <Modal title={current?'Manage account':'Add an account'} onClose={()=>{if(!busy)close();}}>
    <p className="dialog-description">{current?'Rename it, replace the key, or pause its sync.':'Connect an InstaBox account to see and control its machines.'}</p>
    {isDemo&&<div className="notice"><CircleAlert size={17}/><span>Demo mode. Use the sample key <code>ibk_demo_example</code>.</span></div>}
    <form onSubmit={save} className="account-form">
      <label>Account label<input autoFocus value={label} maxLength={60} required placeholder="For example: Main account, Lab" onChange={e=>setLabel(e.target.value)} disabled={busy}/></label>
      <label>{current?'Replace API key':'API key'}<input type="password" autoComplete="new-password" spellCheck={false} value={key} required={!current} placeholder={current?'Leave blank to keep the current key':'ibk_…'} onChange={e=>setKey(e.target.value)} disabled={busy}/></label>
      <p className="field-help">Create a dedicated key under InstaBox <strong>Profile → API keys</strong> with <code>machines:write</code>. Snapshots also need <code>images:read</code>, <code>images:write</code> and <code>images:delete</code>. The full key is never shown again after saving.</p>
      {current&&<label className="checkbox-label"><input type="checkbox" checked={enabled} onChange={e=>setEnabled(e.target.checked)} disabled={busy}/>Enable account sync and machine control</label>}
      {error&&<div className="notice error" role="alert">{error}</div>}
      {remove&&<div className="delete-confirm"><p>Remove “{current?.label}” and its stored key? The machines stay on InstaBox.</p><button type="button" className="button danger" disabled={busy} onClick={erase}>Remove account</button><button type="button" className="button subtle" onClick={()=>setRemove(false)}>Cancel</button></div>}
      <div className="dialog-footer">{current&&<button type="button" className="text-button danger-text" disabled={busy} onClick={()=>setRemove(true)}>Remove account</button>}<button className="button primary" disabled={busy}>{busy?<LoaderCircle size={16} className="spin"/>:<Check size={16}/>} {busy?'Verifying and saving…':'Save account'}</button></div>
    </form>
  </Modal>;
}
export default function App(){
  const [session,setSession]=useState<Session|null>(null),[error,setError]=useState('');
  const refreshSession=useCallback(async()=>{
    setError('');
    try{setSession(await api<Session>('/api/session'));}catch(error){setError(message(error));}
  },[]);
  useEffect(()=>{void refreshSession();},[refreshSession]);
  const signedOut=useCallback(()=>setSession({username:'',authenticated:false,setupRequired:false,demo:isDemo}),[]);
  if(error)return <main className="access-screen"><span className="brand-mark"><Box/></span><h1>Connect to your console</h1><p role="alert">{error}</p><button className="button primary" onClick={()=>void refreshSession()}><RefreshCw size={16}/>Try again</button></main>;
  if(!session)return <main className="access-screen"><LoaderCircle size={26} className="spin"/><p>Connecting to your console…</p></main>;
  if(!session.authenticated)return <AuthScreen status={session} onAuthenticated={setSession} refresh={refreshSession}/>;
  return <Dashboard session={session} signedOut={signedOut}/>;
}
function Dashboard({session,signedOut}:{session:Session;signedOut:()=>void}){
  const {route,navigate,link}=usePanelRoute();
  const {choice:themeChoice,cycle:cycleTheme}=useTheme();
  const ThemeIcon=themeChoice==='dark'?Moon:themeChoice==='light'?Sun:Monitor;
  const nextTheme=themeChoice==='dark'?'light':themeChoice==='light'?'system':'dark';
  const themeAction='Theme: '+themeChoice+'. Switch to '+nextTheme+'.';
  const selected=route.selected,history=route.view==='history',telegramOpen=route.view==='telegram',snapshotsOpen=route.view==='snapshots';
  const setSelected=(selected:string)=>navigate({view:'machines',selected});
  const openHistory=()=>navigate({view:'history',selected});
  const openSnapshots=(accountId:string,machineId?:string)=>navigate({view:'snapshots',selected:accountId,machine:machineId});
  const terminalWindows=useTerminalWindows();
  const desktopWindows=useTerminalWindows();
  const [activeSurface,setActiveSurface]=useState<'terminal'|'desktop'>('terminal');
  const remoteSlots=useRef(new Set<string>());
  remoteSlots.current=new Set([...terminalWindows.windows.map(item=>'terminal:'+item.row.machine.id),...desktopWindows.windows.map(item=>'desktop:'+item.row.machine.id)]);
  const [fileRow,setFileRow]=useState<MachineRow|null>(null);
  const [portRow,setPortRow]=useState<MachineRow|null>(null);
  const [fatal,setFatal]=useState('');
  const [accounts,setAccounts]=useState<Account[]>([]),[snapshots,setSnapshots]=useState<Record<string,Snapshot>>({}),[actions,setActions]=useState<Action[]>([]);
  const accountsRef=useRef(accounts);accountsRef.current=accounts;
  const snapshotsRef=useRef(snapshots);snapshotsRef.current=snapshots;
  const seq=useRef<Record<string,number>>({}),refreshLock=useRef(false),submitLock=useRef(new Set<string>());
  const [loaded,setLoaded]=useState(false),[refreshing,setRefreshing]=useState(false),[filter,setFilter]=useState('all'),[search,setSearch]=useState('');
  const [form,setForm]=useState<Account|'new'|null>(null),[detail,setDetail]=useState<MachineRow|null>(null);
  const [keepalive,setKeepalive]=useState<KeepaliveOverview>({intervalMinutes:1,maxMachines:5,settings:{...KEEPALIVE_DEFAULTS},policies:[],lastRunAt:null}),[keepaliveRow,setKeepaliveRow]=useState<MachineRow|null>(null);
  const [submitting,setSubmitting]=useState(new Set<string>()),[toast,setToast]=useState<{text:string;error:boolean}|null>(null),[progressError,setProgressError]=useState('');
  const [visible,setVisible]=useState(!document.hidden),[tick,setTick]=useState(0);
  const notify=useCallback((text:string,error=false)=>setToast({text,error}),[]);
  const authError=useCallback((e:unknown)=>{if(e instanceof ApiError&&e.code==='authentication_required')signedOut();},[signedOut]);
  const refreshActions=useCallback(()=>{void api<{actions:Action[]}>('/api/actions').then(r=>setActions(r.actions)).catch(error=>{authError(error);notify(message(error),true);});},[authError,notify]);
  const refreshOne=useCallback(async(a:Account)=>{
    const ticket=(seq.current[a.id]||0)+1;seq.current[a.id]=ticket;
    try{
      const data=await api<AccountMachines>('/api/accounts/'+a.id+'/machines');
      if(seq.current[a.id]===ticket)setSnapshots(p=>({...p,[a.id]:{...data,failures:0}}));
    }catch(e){
      authError(e);if(seq.current[a.id]!==ticket)return;
      setSnapshots(p=>{const failures=(p[a.id]?.failures||0)+1;return {...p,[a.id]:{...p[a.id],error:message(e),failures,retryAt:Date.now()+Math.min(60000,10000*2**Math.min(failures-1,3))}};});
    }
  },[authError]);
  const refresh=useCallback(async(force=false)=>{
    if(refreshLock.current)return;
    refreshLock.current=true;setRefreshing(true);
    try{await concurrent(accountsRef.current.filter(a=>a.enabled&&(force||(snapshotsRef.current[a.id]?.retryAt||0)<=Date.now())),refreshOne);}
    finally{refreshLock.current=false;setRefreshing(false);}
  },[refreshOne]);
  const reloadAccounts=useCallback(async()=>{
    const r=await api<{accounts:Account[]}>('/api/accounts');accountsRef.current=r.accounts;setAccounts(r.accounts);
    await refresh(true);
  },[refresh]);
  useEffect(()=>{
    if(loaded&&selected!=='all'&&!accounts.some(account=>account.id===selected))navigate({...route,selected:'all'},true);
  },[loaded,accounts,selected,route,navigate]);
  useEffect(()=>{setFilter('all');setSearch('');},[selected]);
  useEffect(()=>{
    let cancelled=false;
    void(async()=>{try{
      const [a,b,automation]=await Promise.all([api<{accounts:Account[]}>('/api/accounts'),api<{actions:Action[]}>('/api/actions'),api<KeepaliveOverview>('/api/keepalive')]);if(cancelled)return;
      accountsRef.current=a.accounts;setAccounts(a.accounts);setActions(b.actions);setKeepalive(automation);await refresh(true);if(!cancelled)setLoaded(true);
    }catch(e){if(!cancelled){authError(e);setFatal(message(e));}}})();
    return()=>{cancelled=true;};
  },[refresh,authError]);
  useEffect(()=>{
    const timer=setInterval(()=>{if(!document.hidden){void api<KeepaliveOverview>('/api/keepalive').then(setKeepalive).catch(authError);void api<{actions:Action[]}>('/api/actions').then(value=>setActions(value.actions)).catch(authError);}},60000);
    return()=>clearInterval(timer);
  },[authError]);
  useEffect(()=>{
    if(!session||fatal)return;
    const timer=setInterval(()=>{if(!document.hidden)void refresh();},10000);
    const clock=setInterval(()=>setTick(t=>t+1),5000);
    const visibility=()=>{setVisible(!document.hidden);if(!document.hidden){void refresh(true);void api<{actions:Action[]}>('/api/actions').then(r=>setActions(r.actions)).catch(authError);}};
    document.addEventListener('visibilitychange',visibility);
    return()=>{clearInterval(timer);clearInterval(clock);document.removeEventListener('visibilitychange',visibility);};
  },[session,fatal,refresh,authError]);
  useEffect(()=>{if(!toast)return;const t=setTimeout(()=>setToast(null),toast.error?9000:4500);return()=>clearTimeout(t);},[toast]);
  const pollKey=actions.filter(pending).slice(0,3).map(a=>a.id).join(',');
  useEffect(()=>{
    if(!pollKey||!visible||fatal)return;
    const abort=new AbortController();
    for(const id of pollKey.split(','))void(async()=>{
      while(!abort.signal.aborted){
        try{
          const {action:a}=await api<{action:Action}>('/api/actions/'+id+'?wait=25',{signal:abort.signal});if(abort.signal.aborted)break;
          setProgressError('');setActions(p=>merge(p,a));
          if(!pending(a)){const account=accountsRef.current.find(x=>x.id===a.accountId);if(account?.enabled)await refreshOne(account);if(a.state==='succeeded')notify(a.machineName+' · '+actionLabels[a.type]+' complete');if(a.state==='failed')notify(a.errorMessage||'The operation failed.',true);break;}
          await new Promise(r=>setTimeout(r,1000));
        }catch(e){if(abort.signal.aborted)break;authError(e);setProgressError('Progress is temporarily unavailable. Retrying; the result is not confirmed yet.');await new Promise(r=>setTimeout(r,5000));}
      }
    })();
    return()=>abort.abort();
  },[pollKey,visible,fatal,refreshOne,notify,authError]);
  const rows=useMemo(()=>{
    const map=new Map<string,MachineRow>();
    for(const account of accounts.filter(a=>a.enabled&&(selected==='all'||selected===a.id))){
      const s=snapshots[account.id];if(!s?.machines)continue;
      for(const machine of s.machines.filter(m=>m.state!=='deleted')){
        const next:MachineRow={machine,account,sources:[account],checkedAt:s.checkedAt||'',stale:Boolean(s.error)||Date.now()-Date.parse(s.checkedAt||'')>30000};
        const old=map.get(machine.id);
        if(!old)map.set(machine.id,next);
        else{const winner=(old.stale&&!next.stale)||(old.stale===next.stale&&next.checkedAt>old.checkedAt)?next:old;map.set(machine.id,{...winner,sources:[...old.sources,account]});}
      }
    }
    return [...map.values()].sort((a,b)=>a.machine.name.localeCompare(b.machine.name));
  },[accounts,snapshots,selected,tick]);
  const shown=rows.filter(r=>(filter==='all'||r.machine.state===filter)&&(r.machine.name+r.machine.id+r.account.label).toLowerCase().includes(search.trim().toLowerCase()));
  const errors=accounts.filter(a=>a.enabled&&(selected==='all'||selected===a.id)&&snapshots[a.id]?.error);
  const busyMap=new Map(actions.filter(unresolved).map(a=>[a.machineId,a]));
  const total=new Set(accounts.filter(a=>a.enabled).flatMap(a=>(snapshots[a.id]?.machines||[]).map(m=>m.id))).size;
  const policyFor=(id:string)=>keepalive.policies.find(p=>p.machineId===id&&p.mode!=='off');
  const activeKeepalive=keepalive.policies.filter(p=>p.mode!=='off'&&(selected==='all'||p.accountId===selected));
  async function change(row:MachineRow,type:ActionType,retry?:Action){
    if(submitLock.current.has(row.machine.id))return;
    submitLock.current.add(row.machine.id);setSubmitting(new Set(submitLock.current));const requestId=retry?.id||crypto.randomUUID();
    try{
      const {action:a}=await api<{action:Action}>('/api/accounts/'+row.account.id+'/machines/'+row.machine.id+'/actions',{method:'POST',body:{type,requestId}});
      setActions(p=>merge(p,a));
      if(a.state==='failed'){notify(a.errorMessage||'The operation failed.',true);openHistory();}
      else if(a.state==='unknown'){notify('Result unconfirmed. Retry the original request from the activity log.',true);openHistory();}
      else notify(a.state==='succeeded'?'Operation complete.':'Submitted '+actionLabels[type]+'; confirming the result.');
      await refreshOne(row.account);
    }catch(e){
      authError(e);notify(message(e),true);
      if(e instanceof ApiError&&(e.code==='network_error'||e.status>=500)){
        const a:Action={id:requestId,accountId:row.account.id,machineId:row.machine.id,machineName:row.machine.name,type,source:retry?.source||'web',state:'unknown',operationId:null,phase:'',errorCode:e.code,errorMessage:'The connection dropped and the result is unconfirmed. Retrying reuses the original request.',createdAt:retry?.createdAt||new Date().toISOString(),updatedAt:new Date().toISOString(),processesPreserved:null};
        setActions(p=>merge(p,a));openHistory();
      }
    }finally{submitLock.current.delete(row.machine.id);setSubmitting(new Set(submitLock.current));}
  }
  function retry(a:Action){
    const account=accounts.find(x=>x.id===a.accountId);if(!account?.enabled){notify('Enable and restore the original account first.',true);return;}
    const machine=snapshots[account.id]?.machines?.find(m=>m.id===a.machineId)||{id:a.machineId,name:a.machineName} as Machine;
    void change({account,machine,sources:[account],checkedAt:'',stale:true},a.type,a);
  }
  function control(r:MachineRow){
    const busy=busyMap.get(r.machine.id);
    if(submitting.has(r.machine.id)||(busy&&pending(busy)))return <button className="button compact subtle" disabled><LoaderCircle size={14} className="spin"/>Working</button>;
    if(busy?.state==='unknown')return <button className="button compact" onClick={()=>openHistory()}><CircleAlert size={14}/>Unconfirmed</button>;
    const type=r.machine.state==='running'?'suspend':r.machine.state==='suspended'?'resume':r.machine.state==='stopped'?'start':null;
    if(!type||r.machine.operationId)return <span className="muted operation-hint">Waiting for the current operation</span>;
    return <button className={'button compact '+(type==='suspend'?'':'resume-button')} disabled={r.stale} onClick={()=>void change(r,type)}>{type==='suspend'?<Pause size={14}/>:<Play size={14}/>} {actionLabels[type]}</button>;
  }
  const latest=(row:MachineRow):MachineRow=>{
    const account=accounts.find(item=>item.id===row.account.id);
    const snapshot=snapshots[row.account.id];
    const machine=snapshot?.machines?.find(item=>item.id===row.machine.id);
    return {...row,sources:row.sources.map(source=>accounts.find(item=>item.id===source.id)||{...source,enabled:false}),account:account||{...row.account,enabled:false},machine:machine||row.machine,
      checkedAt:snapshot?.checkedAt||row.checkedAt,stale:!account||Boolean(snapshot?.error)||Date.now()-Date.parse(snapshot?.checkedAt||'')>30000};
  };
  function openTerminal(row:MachineRow){
    const key='terminal:'+row.machine.id;
    if(!remoteSlots.current.has(key)&&remoteSlots.current.size>=8){notify('Terminals and remote desktops share a limit of 8 open windows. Close one first.',true);return;}
    remoteSlots.current.add(key);setActiveSurface('terminal');
    terminalWindows.open(row);
  }
  function openDesktop(row:MachineRow){
    const key='desktop:'+row.machine.id;
    if(!remoteSlots.current.has(key)&&remoteSlots.current.size>=8){notify('Terminals and remote desktops share a limit of 8 open windows. Close one first.',true);return;}
    remoteSlots.current.add(key);setActiveSurface('desktop');desktopWindows.open(row);
  }
  async function logout(){
    try{await Promise.allSettled(desktopWindows.windows.map(({row})=>api('/api/accounts/'+row.account.id+'/machines/'+row.machine.id+'/desktop',{method:'POST',body:{action:'handback'},signal:AbortSignal.timeout(3000)})));await api('/api/auth/logout',{method:'POST',body:{}});signedOut();}catch(error){authError(error);notify(message(error),true);}
  }
  if(fatal)return <main className="access-screen"><span className="brand-mark"><Box/></span><h1>Connect to your console</h1><p role="alert">{fatal}</p><button className="button primary" onClick={()=>location.reload()}><RefreshCw size={16}/>Try again</button></main>;
  return <div className="app-shell">
    <aside className="sidebar">
      <a {...link({view:'machines',selected:'all'})} className="brand"><span className="brand-mark"><Box size={23}/></span><span>instabox<span className="brand-sub">PANEL</span></span></a>
      <div className="workspace-label"><span className="workspace-avatar">{session.username[0]?.toUpperCase()||'I'}</span><div><strong>Private workspace</strong><small>Your own console</small></div><ShieldCheck size={17}/></div>
      <div className="sidebar-caption">Workspace</div>
      <a {...link({view:'machines',selected:'all'})} className={'nav-item '+(selected==='all'&&route.view==='machines'?'selected':'')} aria-current={selected==='all'&&route.view==='machines'?'page':undefined}><Layers3 size={18}/><span>All machines</span><span className="nav-count">{total}</span></a>
      <a {...link({view:'history',selected})} className={'nav-item '+(history?'selected':'')} aria-current={history?'page':undefined}><Activity size={18}/><span>Activity log</span>{actions.some(unresolved)&&<span className="nav-count">{actions.filter(unresolved).length}</span>}</a>
      <a {...link({view:'snapshots',selected})} className={'nav-item '+(snapshotsOpen?'selected':'')} aria-current={snapshotsOpen?'page':undefined}><Archive size={18}/><span>Snapshots</span></a>
      <a {...link({view:'telegram',selected})} className={'nav-item '+(telegramOpen?'selected':'')} aria-current={telegramOpen?'page':undefined}><Send size={18}/><span>Telegram</span></a>
      <div className="sidebar-caption account-caption"><span>Connected accounts <span>{accounts.length}</span></span><button className="icon-button" aria-label="Add account" onClick={()=>setForm('new')}><Plus size={17}/></button></div>
      <div className="account-nav">{accounts.map(a=><div key={a.id} className={'account-nav-row '+(selected===a.id&&route.view==='machines'?'selected':'')}><a {...link({view:'machines',selected:a.id})} className="account-select" aria-current={selected===a.id&&route.view==='machines'?'page':undefined}><span className={'connection-dot '+(!a.enabled?'disabled':snapshots[a.id]?.error?'bad':'good')}/><span><strong>{a.label}</strong><small>{a.enabled?a.login||a.email||'Connected':'Disabled'}</small></span></a><button className="icon-button" aria-label={'Manage account '+a.label} onClick={()=>setForm(a)}><Ellipsis size={18}/></button></div>)}</div>
      <button className="add-account" onClick={()=>setForm('new')}><Plus size={16}/>Connect another account</button>
      <div className="sidebar-bottom"><div className="protected"><ShieldCheck size={16}/>{isDemo?'Local demo workspace':'Private access protected'}</div><div className="profile"><span className="profile-avatar">{session.username[0]?.toUpperCase()||'I'}</span><div><strong>{session.username}</strong><small>Administrator</small></div><button className="icon-button" aria-label="Sign out" onClick={()=>void logout()}><LogOut size={16}/></button></div></div>
    </aside>
    <main className="main"><header className="topbar"><div className="breadcrumb"><span>Workspace</span><ChevronRight size={14}/>{route.view==='machines'?<strong>{selected==='all'?'All machines':accounts.find(a=>a.id===selected)?.label}</strong>:<><a {...link({view:'machines',selected:'all'})}>All machines</a><ChevronRight size={14}/><strong>{history?'Activity log':telegramOpen?'Telegram':snapshotsOpen?'Snapshots':'Page'}</strong></>}</div><div className="topbar-links"><button className="icon-button theme-toggle" aria-label={themeAction} title={themeAction} onClick={cycleTheme}><ThemeIcon size={16}/></button><span className="topbar-divider" aria-hidden="true"/><a className="official-link" href="https://dashboard.instabox.sh" target="_blank" rel="noreferrer">Official console<ArrowUpRight size={14}/></a><button className="icon-button mobile-logout" aria-label="Sign out" onClick={()=>void logout()}><LogOut size={16}/></button></div></header>
    <div className="content">
      {isDemo&&<div className="demo-banner"><span className="demo-dot"/><strong>Demo mode</strong><span>Sample accounts and machines. Buttons never touch real resources.</span></div>}
      {history?<HistoryPage actions={actions} accounts={accounts} submitting={submitting} retry={retry} onRefresh={refreshActions}/>:telegramOpen?<><div className="page-heading"><div><h1>Telegram bot</h1><p>Control machines and receive offline alerts in a private chat.</p></div></div><TelegramForm/></>:snapshotsOpen?<Suspense fallback={<div className="toast">Loading snapshots…</div>}><SnapshotLibrary accounts={accounts} rows={rows} initialAccount={selected} initialMachine={route.machine} onFilter={(accountId,machineId)=>navigate({view:'snapshots',selected:accountId,machine:machineId},true)} notify={notify}/></Suspense>:<>
      <div className="page-heading"><div><h1>{selected==='all'?'Machine overview':accounts.find(a=>a.id===selected)?.label}</h1><p>Every machine, in one place.</p></div><button className="button primary" onClick={()=>setForm('new')}><Plus size={17}/>Add account</button></div>
      <div className="mobile-scope"><label>Account<select aria-label="Current account" value={selected} onChange={e=>setSelected(e.target.value)}><option value="all">All accounts</option>{accounts.map(a=><option value={a.id} key={a.id}>{a.label}{a.enabled?'':' (disabled)'}</option>)}</select></label>{selected!=='all'&&<button className="button compact" onClick={()=>setForm(accounts.find(a=>a.id===selected)!)}>Manage account</button>}</div>
      <div className="stats"><div className="stat"><span className="stat-icon"><Server size={20}/></span><div><span className="stat-label">Machines</span><strong>{rows.length}<small>machines</small></strong></div><span className="stat-note">{accounts.filter(a=>a.enabled).length} accounts enabled</span></div><div className="stat"><span className="stat-icon running"><Activity size={20}/></span><div><span className="stat-label">Running</span><strong>{rows.filter(r=>!r.stale&&r.machine.state==='running').length}<small>machines</small></strong></div><span className="stat-note">Up right now</span></div><div className="stat"><span className="stat-icon paused"><Pause size={20}/></span><div><span className="stat-label">Suspended</span><strong>{rows.filter(r=>!r.stale&&r.machine.state==='suspended').length}<small>machines</small></strong></div><span className="stat-note">Ready when you are</span></div></div>
      {activeKeepalive.length>0&&<section className="keepalive-overview" aria-label="Keepalive overview"><header><HeartPulse size={17}/><strong>Keepalive</strong><span>{activeKeepalive.length} of {keepalive.maxMachines} machines</span><span className="keepalive-overview-meta">checked every {keepalive.intervalMinutes}m · lease {keepalive.settings.leaseTtlSeconds}s{keepalive.settings.rotate?' · rotation on':''}</span><button className="icon-button" aria-label="Refresh keepalive" title="Refresh keepalive" onClick={()=>void api<KeepaliveOverview>('/api/keepalive').then(setKeepalive).catch(error=>notify(message(error),true))}><RefreshCw size={13}/></button></header><div className="keepalive-overview-list">{activeKeepalive.map(policy=>{const row=rows.find(r=>r.machine.id===policy.machineId);const live=policy.leaseExpiresAt&&Date.parse(policy.leaseExpiresAt)>Date.now();const soon=keepalive.settings.rotate&&policy.runLeftMinutes!==null&&policy.runLeftMinutes<=keepalive.settings.rotateMarginMinutes;return <button key={policy.machineId} className="keepalive-chip" disabled={!row} onClick={()=>row&&setKeepaliveRow(row)}><span className={'keepalive-dot '+(live?'live':'idle')}/><span><strong>{policy.machineName}</strong><small>{policy.mode==='always'?'Always on':'Time windows'} · {live?'lease until '+new Date(policy.leaseExpiresAt!).toISOString().slice(11,16)+' UTC':'no active lease'}{policy.runLeftMinutes!==null?' · run left '+policy.runLeftMinutes+'m':''}</small></span>{soon&&<span className="keepalive-warn">Rotates soon</span>}{policy.cooldownUntil&&Date.parse(policy.cooldownUntil)>Date.now()&&<span className="keepalive-warn">Cooldown</span>}</button>})}</div></section>}
      {errors.map(a=><div className="notice error account-error" role="alert" key={a.id}><CircleAlert size={17}/><div><strong>{a.label} cannot sync right now</strong><span>{snapshots[a.id].error} {snapshots[a.id].checkedAt?'Last successful check: '+ago(snapshots[a.id].checkedAt)+'.':''}</span></div><button className="text-button" onClick={()=>setForm(a)}>Manage account</button></div>)}
      {progressError&&<div className="notice error" role="status">{progressError}</div>}
      <section className="machine-panel" aria-label="Machine list">
        <div className="panel-top"><div><h2>Machines <span>{shown.length}</span></h2><p>Suspend keeps the workspace; resume continues it.</p></div><div className="refresh-area"><span className="sync-label"><span className={'connection-dot '+(visible?'good':'disabled')}/>{visible?'Refreshing every 10s':'Background refresh paused'}</span><button className="icon-button refresh-button" aria-label="Refresh machines" disabled={refreshing} onClick={()=>void refresh(true)}><RefreshCw size={17} className={refreshing?'spin':''}/></button></div></div>
        <div className="toolbar"><div className="filter-tabs" aria-label="Filter by state">{[['all','All'],['running','Running'],['suspended','Suspended'],['stopped','Stopped']].map(([v,t])=><button key={v} className={filter===v?'active':''} aria-pressed={filter===v} onClick={()=>setFilter(v)}>{t}</button>)}</div><label className="search-box"><Search size={16}/><input aria-label="Search machines" placeholder="Search by machine name or ID…" value={search} onChange={e=>setSearch(e.target.value)}/></label></div>
        {!loaded?<div className="empty"><LoaderCircle size={27} className="spin"/><h3>Connecting to your machines</h3></div>:!shown.length?<div className="empty"><span className="empty-icon"><Box size={30}/></span><h3>{!accounts.length?'Connect your first account':!rows.length?'No machines here yet':'No matching machines'}</h3><p>{!accounts.length?'Add an InstaBox API key to start managing machines.':errors.length?'The last check did not finish. Restore the connection and refresh.':'Change the account or filter, or create a machine in the official console.'}</p>{!accounts.length&&<button className="button primary" onClick={()=>setForm('new')}>Add account</button>}</div>:
        <div className="table-wrap"><table className="machines"><thead><tr><th>Machine</th><th>Account</th><th>State</th><th>Last check</th><th className="actions-cell">Actions</th></tr></thead><tbody>{shown.map(r=>{const policy=policyFor(r.machine.id);const left=r.machine.state==='running'?runLeftMinutes(r.machine):null;return <tr key={r.machine.id} data-machine={r.machine.name}>
          <td><div className="machine-name"><span className={'machine-icon '+(r.machine.state==='running'&&!r.stale?'on':'')}><Box size={20}/></span><div><button className="name-button" onClick={()=>setDetail(r)}>{r.machine.name}</button><small>{r.machine.spec.vcpus} vCPU<span>·</span>{r.machine.spec.memMiB/1024} GB RAM</small></div></div></td>
          <td><span className="account-pill">{r.account.label}</span>{r.sources.length>1&&<small className="source-count">{r.sources.length-1} more {r.sources.length===2?'account':'accounts'} can access</small>}</td>
          <td><span className={'state-badge '+(r.stale?'unknown':r.machine.state)}><span/>{r.stale?'Data is stale':stateLabels[r.machine.state]}</span>{r.stale?<small className="state-detail">Last: {stateLabels[r.machine.state]}</small>:r.machine.state==='running'&&!r.machine.runtime.ready?<small className="state-detail">Waiting for service</small>:policy&&left!==null?<small className={'state-detail '+(left<=keepalive.settings.rotateMarginMinutes?'warn':'')}>Run left {left}m</small>:null}</td>
          <td className="last-checked"><Clock3 size={13}/>{ago(r.checkedAt)}</td>
          <td className="actions-cell"><div className="row-actions"><div className="action-primary">{control(r)}</div><div className="action-group"><button className="icon-button" aria-label={'Open terminal for '+r.machine.name} disabled={r.stale} onClick={()=>openTerminal(r)}><TerminalSquare size={17}/></button><button className="icon-button" title="Remote desktop" aria-label={'Open remote desktop for '+r.machine.name} disabled={r.stale} onClick={()=>openDesktop(r)}><Monitor size={17}/></button><button className="icon-button" title="Files" aria-label={'Manage files on '+r.machine.name} onClick={()=>setFileRow(r)}><FolderOpen size={17}/></button><button className="icon-button" title="Port forwarding" aria-label={'View port forwarding for '+r.machine.name} onClick={()=>setPortRow(r)}><Network size={17}/></button><button className="icon-button" title="Snapshots" aria-label={'View snapshots for '+r.machine.name} onClick={()=>openSnapshots(r.account.id,r.machine.id)}><Archive size={17}/></button></div><div className="action-group action-tools"><button className={'icon-button keepalive-button'+(policy?' enabled':'')} aria-label={'Keepalive settings for '+r.machine.name} title="Keepalive" onClick={()=>setKeepaliveRow(r)}><HeartPulse size={17}/></button></div><div className="action-group action-more"><button className="icon-button" aria-label={'View details for '+r.machine.name} onClick={()=>setDetail(r)}><Ellipsis size={18}/></button></div></div></td>
        </tr>})}</tbody></table></div>}
        <footer className="panel-footer"><span><ShieldCheck size={14}/>State checks never wake a machine or reset its idle timer.</span><span>{refreshing?'Syncing…':errors.length?'Some accounts did not sync':'Synced per account'}</span></footer>
      </section>
      <div className="bottom-note"><Pause size={15}/><span>Machines with keepalive on renew their lease automatically inside the time window. Terminal activity also counts as machine activity.</span></div>
      </>}
    </div><footer className="site-footer"><span>© {new Date().getFullYear()} <a href="https://github.com/meicuode/InstaBoxPanel" target="_blank" rel="noopener noreferrer">InstaBoxPanel</a> · English fork</span><span aria-hidden="true">·</span><a href="https://instabox.sh" target="_blank" rel="noopener noreferrer">InstaBox</a></footer></main>
    <nav className="mobile-dock" aria-label="Primary">
      <a {...link({view:'machines',selected:'all'})} className={selected==='all'&&route.view==='machines'?'active':''} aria-current={selected==='all'&&route.view==='machines'?'page':undefined}><Layers3 size={18}/><span>Machines</span></a>
      <a {...link({view:'snapshots',selected})} className={snapshotsOpen?'active':''} aria-current={snapshotsOpen?'page':undefined}><Archive size={18}/><span>Snapshots</span></a>
      <a {...link({view:'history',selected})} className={history?'active':''} aria-current={history?'page':undefined}><Activity size={18}/><span>Activity</span></a>
      <a {...link({view:'telegram',selected})} className={telegramOpen?'active':''} aria-current={telegramOpen?'page':undefined}><Send size={18}/><span>Telegram</span></a>
    </nav>
    {toast&&<div className={'toast '+(toast.error?'toast-error':'')} role={toast.error?'alert':'status'}>{toast.error?<CircleAlert size={18}/>:<Check size={18}/>}<span>{toast.text}</span><button className="icon-button" aria-label="Dismiss" onClick={()=>setToast(null)}><X size={16}/></button></div>}
    {form&&<AccountForm current={form==='new'?null:form} close={()=>setForm(null)} saved={reloadAccounts}/>}
    {detail&&<Details row={latest(detail)} control={control(latest(detail))} close={()=>setDetail(null)} stop={()=>void change(latest(detail),'stop')} busy={submitting.has(detail.machine.id)||busyMap.has(detail.machine.id)} terminal={()=>{openTerminal(latest(detail));setDetail(null);}} desktop={()=>{openDesktop(latest(detail));setDetail(null);}} files={()=>{setFileRow(latest(detail));setDetail(null);}} ports={()=>{setPortRow(latest(detail));setDetail(null);}} snapshots={()=>{const row=latest(detail);openSnapshots(row.account.id,row.machine.id);setDetail(null);}}/>}

    {fileRow&&<Suspense fallback={<div className="toast">Loading files…</div>}><FilePane key={fileRow.machine.id} row={latest(fileRow)} onClose={()=>setFileRow(null)} onAuthError={authError}/></Suspense>}
    {portRow&&<Suspense fallback={<div className="toast">Loading port forwarding…</div>}><PortPane key={portRow.machine.id} row={latest(portRow)} onClose={()=>setPortRow(null)} onAuthError={authError}/></Suspense>}
    {keepaliveRow&&<KeepaliveForm row={latest(keepaliveRow)} overview={keepalive} close={()=>setKeepaliveRow(null)} saved={value=>{setKeepalive(value);notify('Keepalive settings saved.');}}/>}
    {terminalWindows.windows.map(({row:terminal,minimized},index)=><Suspense key={terminal.machine.id} fallback={<div className="toast" role="status">Loading terminal…</div>}><TerminalPane row={latest(terminal)} control={control(latest(terminal))} index={index} active={activeSurface==='terminal'&&terminalWindows.activeId===terminal.machine.id} minimized={minimized} onActivate={()=>{setActiveSurface('terminal');terminalWindows.activate(terminal.machine.id);}} onMinimize={()=>terminalWindows.hide(terminal.machine.id,false)} onClose={()=>terminalWindows.hide(terminal.machine.id,true)}/></Suspense>)}
    <TerminalDock windows={terminalWindows.windows.filter(item=>item.minimized)} restore={id=>{setActiveSurface('terminal');terminalWindows.restore(id);}} close={terminalWindows.close}/>
    {desktopWindows.windows.map(({row,minimized},index)=><Suspense key={row.machine.id} fallback={<div className="toast">Loading desktop…</div>}><DesktopPane row={latest(row)} index={index} active={activeSurface==='desktop'&&desktopWindows.activeId===row.machine.id} minimized={minimized} onActivate={()=>{setActiveSurface('desktop');desktopWindows.activate(row.machine.id);}} onMinimize={()=>desktopWindows.hide(row.machine.id,false)} onClose={()=>desktopWindows.close(row.machine.id)}/></Suspense>)}
    {!!desktopWindows.windows.some(item=>item.minimized)&&<aside className="desktop-dock" aria-label="Minimized remote desktops">{desktopWindows.windows.filter(item=>item.minimized).map(({row})=><div key={row.machine.id}><button aria-label={'Restore remote desktop for '+row.machine.name} onClick={()=>{setActiveSurface('desktop');desktopWindows.restore(row.machine.id);}}><Monitor size={16}/>{row.machine.name}</button><button aria-label={'Disconnect remote desktop for '+row.machine.name} onClick={()=>desktopWindows.close(row.machine.id)}><X size={15}/></button></div>)}</aside>}

  </div>;
}
function HistoryPage({actions,accounts,submitting,retry,onRefresh}:{actions:Action[];accounts:Account[];submitting:Set<string>;retry:(action:Action)=>void;onRefresh:()=>void}){
  return <>
    <div className="page-heading"><div><h1>Activity log</h1><p>Operations from the web, Telegram and keepalive, newest first.</p></div><button className="button" onClick={onRefresh}><RefreshCw size={15}/>Refresh</button></div>
    <section className="activity-panel" aria-label="Activity log">
      {!actions.length?<div className="empty"><Activity size={30}/><h3>No activity yet</h3><p>Machine actions and keepalive work will appear here.</p></div>:<div className="history-list">{actions.map(a=><div className="history-row" key={a.id}><span className={'history-icon '+a.state}>{pending(a)?<LoaderCircle size={18} className="spin"/>:a.state==='succeeded'?<Check size={18}/>:<CircleAlert size={18}/>}</span><div className="history-body"><strong>{actionLabels[a.type]} · {a.machineName}</strong><small>{accounts.find(x=>x.id===a.accountId)?.label||'Removed account'} · {when(a.createdAt)}</small><p className="history-origin">Source: {actionSourceLabels[a.source||'unknown']}</p>{a.errorMessage&&<p className="history-error">{a.errorMessage}</p>}{a.type==='resume'&&a.processesPreserved===false&&<p className="history-error">The machine restarted and the previous processes were not preserved.</p>}</div><div className="history-result"><span>{{submitting:'Submitting',queued:'Queued',running:'Running',succeeded:'Complete',failed:'Failed',unknown:'Unconfirmed'}[a.state]}</span>{a.state==='unknown'&&<button className="button compact" disabled={submitting.has(a.machineId)} onClick={()=>retry(a)}>Retry original request</button>}</div></div>)}</div>}
    </section>
  </>;
}
function Details({row,control,close,stop,busy,terminal,desktop,snapshots,ports,files}:{row:MachineRow;control:ReactNode;close:()=>void;stop:()=>void;busy:boolean;terminal:()=>void;desktop:()=>void;snapshots:()=>void;ports:()=>void;files:()=>void}){
  const [confirm,setConfirm]=useState(false);const m=row.machine;
  const left=m.state==='running'?runLeftMinutes(m):null;
  return <Modal title={m.name} onClose={close}><div className="detail-status"><span className={'state-badge '+(row.stale?'unknown':m.state)}><span/>{row.stale?'Data is stale':stateLabels[m.state]}</span><div className="row-actions">{control}<button className="button compact" disabled={row.stale} onClick={terminal}><TerminalSquare size={14}/>Terminal</button><button className="button compact" disabled={row.stale} onClick={desktop}><Monitor size={14}/>Desktop</button><button className="button compact" onClick={files}><FolderOpen size={14}/>Files</button><button className="button compact" onClick={ports}><Network size={14}/>Ports</button><button className="button compact" onClick={snapshots}><Archive size={14}/>Snapshots</button></div></div>
    <dl className="details">{[['Machine ID',m.id],['Accessible accounts',row.sources.map(a=>a.label).join(', ')],['Organization ID',m.orgId||'—'],['Size',m.spec.vcpus+' vCPU / '+m.spec.memMiB/1024+' GB'],['Idle auto-pause',m.autoSuspendAfterSeconds===null?'Off':m.autoSuspendAfterSeconds/60+' minutes'],['Run cap',m.maxRunMinutes===null||m.maxRunMinutes<0?'Unlimited':m.maxRunMinutes+' minutes'],...(left!==null?[['Run left',left+' minutes'] as [string,string]]:[]),...(m.cooldownUntil&&Date.parse(m.cooldownUntil)>Date.now()?[['Cooldown until',when(m.cooldownUntil)] as [string,string]]:[]),['Service ready',m.runtime.ready?'Ready':'Not ready yet'],['Last check',row.checkedAt?when(row.checkedAt):'—']].map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
    {m.state==='running'&&<div className="stop-section"><h3><Square size={15}/>Stop machine</h3><p>Stopping ends the current processes and keeps the files. The next start boots it again.</p>{confirm?<div className="stop-confirm"><span>End every process on this machine?</span><button className="button danger" disabled={busy||row.stale} onClick={()=>{setConfirm(false);stop();}}>Confirm stop</button><button className="button subtle" onClick={()=>setConfirm(false)}>Cancel</button></div>:<button className="button" disabled={busy||row.stale} onClick={()=>setConfirm(true)}>Stop machine…</button>}</div>}
  </Modal>;
}
