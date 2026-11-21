import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import RFB from '@novnc/novnc';
import { Monitor, X, Maximize2, Minimize2, PanelBottomClose, RefreshCw, MousePointer2, Bot, ClipboardPaste, Copy, LoaderCircle, Keyboard } from 'lucide-react';
import { api, isDemo } from './api';
import type { DesktopCommand, DesktopState } from '../shared/resources';
import type { MachineRow } from './App';
import { useFloatingWindow } from './useFloatingWindow';

const desktopResolutions = [
  { width: 1024, height: 768 },
  { width: 1280, height: 720 },
  { width: 1600, height: 900 },
  { width: 1920, height: 1080 },
];

const XK_BACKSPACE = 0xff08;
const XK_TAB = 0xff09;
const XK_RETURN = 0xff0d;
const XK_ESCAPE = 0xff1b;
const XK_DELETE = 0xffff;
const XK_LEFT = 0xff51;
const XK_UP = 0xff52;
const XK_RIGHT = 0xff53;
const XK_DOWN = 0xff54;
const XK_CONTROL_L = 0xffe3;
const XK_ALT_L = 0xffe9;

const SPECIAL_KEY_MAP: Record<string, [number, string]> = {
  Backspace: [XK_BACKSPACE, 'Backspace'],
  Enter: [XK_RETURN, 'Enter'],
  Tab: [XK_TAB, 'Tab'],
  Escape: [XK_ESCAPE, 'Escape'],
  Delete: [XK_DELETE, 'Delete'],
  ArrowLeft: [XK_LEFT, 'ArrowLeft'],
  ArrowUp: [XK_UP, 'ArrowUp'],
  ArrowRight: [XK_RIGHT, 'ArrowRight'],
  ArrowDown: [XK_DOWN, 'ArrowDown'],
};

function charToKeysym(char: string): number {
  const cp = char.codePointAt(0);
  if (cp === undefined) return 0;
  if (cp === 0x0a || cp === 0x0d) return XK_RETURN;
  if (cp === 0x09) return XK_TAB;
  if ((cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff)) return cp;
  if (cp >= 0x100) return 0x01000000 | cp;
  return 0;
}

const KEYBOARD_SENTINEL = ' ';

export default function DesktopPane({row,index,active,minimized,onActivate,onMinimize,onClose}:{row:MachineRow;index:number;active:boolean;minimized:boolean;onActivate:()=>void;onMinimize:()=>void;onClose:()=>void}) {
  const base='/api/accounts/'+row.account.id+'/machines/'+row.machine.id+'/desktop';
  const title=useId(),floating=useFloatingWindow(index),mount=useRef<HTMLDivElement>(null),rfb=useRef<RFB|null>(null);
  const [desktop,setDesktop]=useState<DesktopState|null>(null),[error,setError]=useState(''),[loadError,setLoadError]=useState('');
  const [remoteClipboard,setRemoteClipboard]=useState<string|null>(null),[clipboardNotice,setClipboardNotice]=useState('');
  const [connected,setConnected]=useState(false),[busy,setBusy]=useState(false),[attempt,setAttempt]=useState(0),[fresh,setFresh]=useState(false),[showActions,setShowActions]=useState(false);
  const [showKeyboard,setShowKeyboard]=useState(false),[ctrlMod,setCtrlMod]=useState(false),[altMod,setAltMod]=useState(false);
  const keyboardInput=useRef<HTMLInputElement>(null),composing=useRef(false);
  const [currentResolution,setCurrentResolution]=useState(''),[resolutionSelection,setResolutionSelection]=useState('fit'),[resolutionBusy,setResolutionBusy]=useState(false);
  const resolutionRequest=useRef<AbortController|null>(null);
  const [inputGranted,setInputGranted]=useState(false),mounted=useRef(true),commandEpoch=useRef(0);
  const [refresh,setRefresh]=useState(0),watchHealthy=useRef(false),lastStatus=useRef(0),owned=useRef(false),canInput=useRef(false);
  const enabled=row.account.enabled&&row.machine.state==='running';
  const controlling=inputGranted&&connected&&fresh&&!row.stale&&!minimized&&desktop?.agentPausable&&!desktop.controlError&&desktop.controller==='human'&&desktop.yours;
  canInput.current=!!controlling;
  const apply=(state:DesktopState)=>{setDesktop(state);lastStatus.current=Date.now();setFresh(true);setLoadError('');if(state.controller!=='human'||!state.yours){setInputGranted(false);setRemoteClipboard(null);setClipboardNotice('');}};
  function cancelResolution() {
    if(!resolutionRequest.current)return;
    resolutionRequest.current.abort();resolutionRequest.current=null;
    if(rfb.current)rfb.current.resizeSession=false;
    setResolutionBusy(false);setResolutionSelection('fit');
  }
  function release() {
    commandEpoch.current++;
    cancelResolution();
    setInputGranted(false);setRemoteClipboard(null);setClipboardNotice('');if(!owned.current)return;owned.current=false;if(rfb.current)rfb.current.viewOnly=true;
    if(isDemo)void api(base,{method:'POST',body:{action:'handback'}}).catch(()=>{});
    else void fetch(base,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-Panel-Request':'1'},body:'{"action":"handback"}',keepalive:true}).catch(()=>{});
  }
  useEffect(()=>{
    if(!enabled){setDesktop(null);setFresh(false);return;}
    const controller=new AbortController();let timer:number,disposed=false;
    const poll=async()=>{
      try{if(!watchHealthy.current||isDemo)apply(await api<DesktopState>(base,{signal:controller.signal}));}
      catch(e){if(!disposed){setLoadError(e instanceof Error?e.message:'Could not read the desktop status. Retrying automatically.');setFresh(false);}}
      if(!disposed)timer=window.setTimeout(poll,desktop?.installing?2000:5000);
    };
    void poll();const clock=window.setInterval(()=>{if(Date.now()-lastStatus.current>12000){setFresh(false);if(rfb.current)rfb.current.viewOnly=true;watchHealthy.current=false;}},1000);
    return()=>{disposed=true;controller.abort();clearTimeout(timer);clearInterval(clock);};
  },[base,enabled,refresh,desktop?.installing]);
  useEffect(()=>{
    if(!enabled||!desktop?.running||!mount.current)return;
    let disposed=false,client:RFB|undefined,events:EventSource|undefined,resizeObserver:MutationObserver|undefined;const controller=new AbortController();
    setError('');setConnected(false);setRemoteClipboard(null);setClipboardNotice('');setCurrentResolution('');setResolutionSelection('fit');watchHealthy.current=false;
    if(isDemo){setConnected(true);return()=>setConnected(false);}
    void (async()=>{
      const result=await api<{connection:string}>(base+'/connection',{method:'POST',body:{},signal:controller.signal});
      if(disposed)return;
      const url=new URL(base+'/vnc',location.origin);url.protocol=location.protocol==='https:'?'wss:':'ws:';url.searchParams.set('connection',result.connection);
      client=new RFB(mount.current!,url.href,{shared:true});rfb.current=client;client.viewOnly=true;client.scaleViewport=true;client.resizeSession=false;client.showDotCursor=true;
      resizeObserver=new MutationObserver(()=>{
        const canvas=mount.current?.querySelector('canvas');if(!canvas?.width||!canvas.height)return;
        const actual=`${canvas.width}x${canvas.height}`;setCurrentResolution(actual);
        if(!resolutionRequest.current)setResolutionSelection(value=>value==='fit'||value===actual?value:'fit');
      });
      resizeObserver.observe(mount.current!,{childList:true,subtree:true,attributes:true,attributeFilter:['width','height']});
      client.addEventListener('connect',()=>{
        if(disposed)return;setConnected(true);
        const watch=new URL(base+'/watch',location.origin);watch.searchParams.set('connection',result.connection);events=new EventSource(watch);
        events.addEventListener('status',event=>{try{apply(JSON.parse((event as MessageEvent).data));watchHealthy.current=true;}catch{setFresh(false);watchHealthy.current=false;}});
        events.addEventListener('stale',()=>{setFresh(false);watchHealthy.current=false;if(client)client.viewOnly=true;});
        events.addEventListener('end',()=>{watchHealthy.current=false;setFresh(false);events?.close();});
        events.onerror=()=>{watchHealthy.current=false;setFresh(false);if(client)client.viewOnly=true;events?.close();};
      });
      client.addEventListener('disconnect',()=>{if(!disposed){cancelResolution();setConnected(false);setFresh(false);setRemoteClipboard(null);setClipboardNotice('');setError('The desktop connection closed. Please reconnect.');}events?.close();watchHealthy.current=false;});
      client.addEventListener('clipboard',event=>{
        if(disposed)return;
        const text=(event as CustomEvent<{text:string}>).detail?.text;
        if(typeof text==='string'){
          setRemoteClipboard(text);setClipboardNotice('Received clipboard content from the machine.');
        }
      });
      client.addEventListener('securityfailure',()=>{if(!disposed)setError('The platform refused the desktop connection. Reconnect or check the account permissions.');});
      client.addEventListener('credentialsrequired',()=>{if(!disposed)setError('The platform desktop requires extra credentials. Check the official console.');client?.disconnect();});
    })().catch(e=>{if(!disposed)setError(e instanceof Error?e.message:'Could not connect to the desktop. Select Reconnect desktop to try again.');});
    return()=>{disposed=true;cancelResolution();controller.abort();events?.close();resizeObserver?.disconnect();client?.disconnect();rfb.current=null;watchHealthy.current=false;setConnected(false);};
  },[base,enabled,desktop?.running,attempt]);
  useEffect(()=>{if(!controlling){cancelResolution();setShowKeyboard(false);setCtrlMod(false);setAltMod(false);}if(rfb.current){rfb.current.viewOnly=!controlling;rfb.current.focusOnClick=!!controlling&&active;}},[controlling,active]);
  function sendRfbKey(keysym:number,code?:string) {
    const client=rfb.current;
    if(!client||!canInput.current||!keysym)return;
    if(ctrlMod)client.sendKey(XK_CONTROL_L,'ControlLeft',true);
    if(altMod)client.sendKey(XK_ALT_L,'AltLeft',true);
    client.sendKey(keysym,code||'',true);
    client.sendKey(keysym,code||'',false);
    if(altMod){client.sendKey(XK_ALT_L,'AltLeft',false);setAltMod(false);}
    if(ctrlMod){client.sendKey(XK_CONTROL_L,'ControlLeft',false);setCtrlMod(false);}
  }
  function sendRfbText(text:string) {
    for(const char of text){
      const keysym=charToKeysym(char);
      if(keysym)sendRfbKey(keysym);
    }
  }
  function resetKeyboardInput(el:HTMLInputElement|null) {
    if(!el)return;
    el.value=KEYBOARD_SENTINEL;
    try{el.setSelectionRange(KEYBOARD_SENTINEL.length,KEYBOARD_SENTINEL.length);}catch{}
  }
  function toggleKeyboard() {
    if(showKeyboard){setShowKeyboard(false);setCtrlMod(false);setAltMod(false);return;}
    flushSync(()=>setShowKeyboard(true));
    const el=keyboardInput.current;
    if(el){resetKeyboardInput(el);el.focus({preventScroll:true});}
  }
  function onKeyboardInput(e:FormEvent<HTMLInputElement>) {
    if(composing.current)return;
    const el=e.currentTarget,val=el.value;
    if(val.length<KEYBOARD_SENTINEL.length)sendRfbKey(XK_BACKSPACE,'Backspace');
    else{
      const text=val.startsWith(KEYBOARD_SENTINEL)?val.slice(KEYBOARD_SENTINEL.length):val;
      if(text)sendRfbText(text);
    }
    resetKeyboardInput(el);
  }
  function onKeyboardKeyDown(e:KeyboardEvent<HTMLInputElement>) {
    const special=SPECIAL_KEY_MAP[e.key];
    if(!special)return;
    e.preventDefault();
    sendRfbKey(special[0],special[1]);
    resetKeyboardInput(e.currentTarget);
  }
  const selectedResolution=desktopResolutions.find(item=>`${item.width}x${item.height}`===resolutionSelection);
  useEffect(()=>{if(minimized){release();setRefresh(value=>value+1);}},[minimized]);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;release();};},[base]);
  async function command(action:DesktopCommand) {
    const epoch=++commandEpoch.current;
    setBusy(true);setError('');if(action==='handback'){cancelResolution();setInputGranted(false);setRemoteClipboard(null);setClipboardNotice('');if(rfb.current)rfb.current.viewOnly=true;}
    try{const state=await api<DesktopState>(base,{method:'POST',body:{action}});
      if(action==='takeover')owned.current=state.controller==='human'&&state.yours;
      if(!mounted.current||commandEpoch.current!==epoch){if(action==='takeover')release();return;}
      apply(state);if(action==='takeover')setInputGranted(state.controller==='human'&&state.yours);if(action==='handback')owned.current=false;
      if(action==='start')setAttempt(value=>value+1);setRefresh(value=>value+1);}
    catch(e){if(mounted.current)setError(e instanceof Error?e.message:'The desktop action could not be completed. Try again.');}finally{if(mounted.current)setBusy(false);}
  }
  async function paste() {try{const text=await navigator.clipboard.readText();if(canInput.current)rfb.current?.clipboardPasteFrom(text);}catch{setError('Could not read the clipboard. Check the browser permissions.');}}
  async function copyRemoteClipboard() {
    if(!canInput.current||remoteClipboard===null)return;
    try{await navigator.clipboard.writeText(remoteClipboard);setClipboardNotice('Machine clipboard copied to this device.');setError('');}
    catch{setClipboardNotice('Could not write to this device\'s clipboard. Check the browser permissions.');}
  }
  async function changeResolution(value:string) {
    const match=desktopResolutions.find(item=>`${item.width}x${item.height}`===value),client=rfb.current,target=mount.current;
    if(!client||!target||!controlling||resolutionRequest.current)return;
    if(value!=='fit'&&!match)return;
    setResolutionSelection(value);
    setError('');
    if(!match){client.resizeSession=false;return;}
    const canvas=target.querySelector('canvas');
    if(canvas?.width===match.width&&canvas.height===match.height)return;
    const request=new AbortController();resolutionRequest.current=request;
    const valid=()=>mounted.current&&!request.signal.aborted&&rfb.current===client&&canInput.current;
    setResolutionBusy(true);
    try{
      // noVNC's public API requests the container size. Size it only while
      // negotiating, then use noVNC's own scaling for correct pointer mapping.
      await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
      if(!valid())return;
      client.resizeSession=true;
      const deadline=Date.now()+7000;
      let changed=false;
      while(Date.now()<deadline&&valid()){
        const frame=target.querySelector('canvas');
        if(frame?.width===match.width&&frame.height===match.height){changed=true;break;}
        await new Promise(resolve=>window.setTimeout(resolve,100));
      }
      if(!valid())return;
      if(!changed)throw new Error('The VNC server did not accept the resolution change. Check that it supports dynamic desktop size.');
      setCurrentResolution(value);
    }catch(e){
      if(valid()){
        setResolutionSelection('fit');
        setError(e instanceof Error?e.message:'Could not change the resolution. Try another size or reconnect.');
      }
    }finally{
      // Stop automatic requests before returning the container to window size.
      if(resolutionRequest.current===request){
        client.resizeSession=false;
        resolutionRequest.current=null;
        if(mounted.current){setResolutionBusy(false);if(!valid())setResolutionSelection('fit');}
      }
    }
  }
  return <section hidden={minimized} role="dialog" aria-modal="false" aria-labelledby={title} className={'desktop-dialog'+(active?' active':'')+(floating.maximized?' maximized':'')} style={{...floating.style,zIndex:active?210:105+index}} onPointerDownCapture={onActivate} onFocusCapture={onActivate}>
    <header className="desktop-heading" {...floating.drag} onDoubleClick={e=>{if(!(e.target as HTMLElement).closest('button'))floating.toggleMaximized();}}>
      <div><Monitor size={18}/><h2 id={title}>{row.machine.name} · Remote desktop</h2><small>{isDemo?'Demo':row.account.label}</small></div>
      <div><button className="icon-button" aria-label="Minimize remote desktop" onClick={()=>{release();onMinimize();}}><PanelBottomClose size={17}/></button><button className="icon-button" aria-label={floating.maximized?'Restore remote desktop':'Maximize remote desktop'} onClick={floating.toggleMaximized}>{floating.maximized?<Minimize2 size={17}/>:<Maximize2 size={17}/>}</button><button className="icon-button" aria-label="Close remote desktop" onClick={()=>{release();onClose();}}><X size={19}/></button></div>
    </header>
    <div className="desktop-toolbar"><span className={'desktop-controller '+(controlling?'human':'')}><span className={'connection-dot '+(connected?'good':'bad')}/>{!connected?'Disconnected':!fresh?'Read-only':controlling?'You have control':desktop?.controller==='human'?'In use':'AI control'}{clipboardNotice&&<span className="desktop-clipboard-notice" role="status">{clipboardNotice}</span>}</span>
      <div><label className="desktop-resolution"><span className="sr-only">Remote desktop resolution</span><select aria-label="Remote desktop resolution" title={currentResolution?'Current view '+currentResolution.replace('x',' × '):undefined} disabled={!controlling||resolutionBusy||isDemo} value={resolutionSelection} onChange={event=>void changeResolution(event.currentTarget.value)}><option value="fit">Fit window</option>{desktopResolutions.map(item=>{const key=`${item.width}x${item.height}`;return <option key={key} value={key}>{item.width} × {item.height}</option>;})}</select></label>
      {controlling?<button className="button compact" disabled={busy} onClick={()=>void command('handback')}><Bot size={14}/>Hand back to AI</button>:<button className="button compact" disabled={busy||!connected||!fresh||row.stale||!desktop?.agentPausable||!!desktop.controlError} onClick={()=>void command('takeover')}><MousePointer2 size={14}/>Take control</button>}
      <button className="button compact" disabled={!controlling||isDemo} onClick={()=>void paste()} title="Send to the remote clipboard, then paste in the remote app"><ClipboardPaste size={14}/>Send clipboard</button>
      <button className="button compact" disabled={!controlling||remoteClipboard===null||isDemo} onClick={()=>void copyRemoteClipboard()} title="Copy text in the machine first, then click to copy it here"><Copy size={14}/>Copy to this device</button>
      <button className="button compact" disabled={!controlling||isDemo} onClick={toggleKeyboard} aria-pressed={showKeyboard} title="Open touch keyboard input"><Keyboard size={14}/>Keyboard</button>
      <button className="button compact" onClick={()=>setShowActions(value=>!value)} aria-expanded={showActions}>Activity log</button></div>
    </div>
    {(error||loadError||desktop?.controlError)&&<div className="notice error desktop-notice" role="alert">{error||loadError||desktop?.controlError}</div>}
    <div className="desktop-body">
      {!enabled?<div className="desktop-empty"><Monitor size={36}/><p>Enable the account and resume or start the machine first.</p></div>:!desktop?<div className="desktop-empty"><LoaderCircle className="spin"/><p>Connecting…</p></div>:!desktop.running?<div className="desktop-empty"><Monitor size={36}/><h3>{desktop.installing?'Installing desktop':desktop.failed?'Desktop installation incomplete':desktop.installed?'Desktop is not running':'Desktop is not installed on this machine'}</h3><p>{desktop.installing?'The platform is preparing the graphical environment. The status updates automatically.':desktop.installed?'Once started, you can watch and take over the mouse and keyboard when needed.':'The first install uses about 1.4 GiB of system disk. The platform handles the installation.'}</p><button className="button primary" disabled={busy||desktop.installing} onClick={()=>void command(desktop.installed?'start':'install')}>{busy&&<LoaderCircle size={15} className="spin"/>}{desktop.installed?'Start desktop':'Install desktop'}</button></div>:<div className="desktop-viewport"><div className={'desktop-screen'+(resolutionBusy?' resizing':'')} style={selectedResolution&&resolutionBusy?{width:selectedResolution.width,height:selectedResolution.height}:undefined} ref={mount}>{isDemo&&<div className="demo-desktop"><div className="demo-desktop-bar">Applications　File manager　Terminal</div><div className="demo-desktop-window"><strong>Demo desktop · Text editor</strong><p>This simulates the desktop and control without connecting to a real machine.</p><textarea aria-label="Demo desktop input" placeholder="Take control to type…" disabled={!controlling}/></div></div>}</div>{resolutionBusy&&<div className="desktop-resizing" role="status"><LoaderCircle size={18} className="spin"/>Changing resolution…</div>}</div>}
      {showActions&&<aside className="desktop-actions" aria-label="Recent AI activity"><h3>Recent AI activity</h3>{!desktop?.actions.length?<p>No activity yet.</p>:desktop.actions.slice().reverse().map((action,i)=><div key={action.time+i}><strong>{action.tool}</strong><small>{action.time?new Date(action.time).toLocaleTimeString('en-GB'):''}{action.refused?' · input refused':''}</small></div>)}</aside>}
    </div>
    {showKeyboard&&controlling&&!isDemo&&<div className="desktop-keyboard-bar" role="region" aria-label="Virtual keyboard input">
      <input ref={keyboardInput} className="desktop-keyboard-input" type="text" aria-label="Type to send to remote desktop" placeholder="Type here…" defaultValue={KEYBOARD_SENTINEL} autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} enterKeyHint="send" onFocus={e=>resetKeyboardInput(e.currentTarget)} onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={e=>{composing.current=false;if(e.data)sendRfbText(e.data);resetKeyboardInput(e.currentTarget);}} onInput={onKeyboardInput} onKeyDown={onKeyboardKeyDown}/>
      <div className="desktop-keyboard-keys">
        <button type="button" onMouseDown={e=>e.preventDefault()} onClick={()=>sendRfbKey(XK_ESCAPE,'Escape')}>Esc</button>
        <button type="button" onMouseDown={e=>e.preventDefault()} onClick={()=>sendRfbKey(XK_TAB,'Tab')}>Tab</button>
        <button type="button" className={ctrlMod?'active':''} aria-pressed={ctrlMod} onMouseDown={e=>e.preventDefault()} onClick={()=>setCtrlMod(v=>!v)}>Ctrl</button>
        <button type="button" className={altMod?'active':''} aria-pressed={altMod} onMouseDown={e=>e.preventDefault()} onClick={()=>setAltMod(v=>!v)}>Alt</button>
        <button type="button" onMouseDown={e=>e.preventDefault()} onClick={()=>sendRfbKey(XK_UP,'ArrowUp')} aria-label="Arrow up">↑</button>
        <button type="button" onMouseDown={e=>e.preventDefault()} onClick={()=>sendRfbKey(XK_DOWN,'ArrowDown')} aria-label="Arrow down">↓</button>
        <button type="button" onMouseDown={e=>e.preventDefault()} onClick={()=>sendRfbKey(XK_LEFT,'ArrowLeft')} aria-label="Arrow left">←</button>
        <button type="button" onMouseDown={e=>e.preventDefault()} onClick={()=>sendRfbKey(XK_RIGHT,'ArrowRight')} aria-label="Arrow right">→</button>
        <button type="button" onMouseDown={e=>e.preventDefault()} onClick={()=>sendRfbKey(XK_RETURN,'Enter')}>Enter</button>
        <button type="button" onMouseDown={e=>e.preventDefault()} onClick={()=>sendRfbKey(XK_DELETE,'Delete')}>Del</button>
      </div>
    </div>}
    <footer className="desktop-footer"><span>{desktop&&!desktop.agentPausable?'This machine cannot pause AI input; you can only watch.':'AI input pauses once you take control; control is handed back when you minimize or close.'}</span><button className="button compact" disabled={!enabled||busy} onClick={()=>{setError('');setRefresh(value=>value+1);setAttempt(value=>value+1);}}><RefreshCw size={14}/>Reconnect desktop</button></footer>
    {!floating.maximized&&(['nw','ne','sw','se'] as const).map(corner=><div key={corner} className={'terminal-resize terminal-resize-'+corner} aria-hidden="true" {...floating.resize(corner)}/>)}
  </section>;
}
