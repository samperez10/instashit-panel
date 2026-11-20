import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { Copy, Maximize2, Minimize2, Minus, Plus, RefreshCw, X, ClipboardPaste, TerminalSquare, PanelBottomClose } from 'lucide-react';
import '@xterm/xterm/css/xterm.css';
import { isDemo } from './api';
import type { MachineRow } from './App';
import { useFloatingWindow } from './useFloatingWindow';

export default function TerminalPane({ row, control, onClose, onMinimize, minimized, index, active, onActivate }: { row: MachineRow; control: ReactNode; onClose: () => void; onMinimize: () => void; minimized: boolean; index: number; active: boolean; onActivate: () => void }) {
  const mount=useRef<HTMLDivElement>(null), term=useRef<Terminal|null>(null), socket=useRef<WebSocket|null>(null);
  const windowRef=useRef<HTMLElement>(null), focusAllowed=useRef(active&&!minimized);
  focusAllowed.current=active&&!minimized;
  const titleId=useId(), floating=useFloatingWindow(index), resizeTerminal=useRef<()=>void>(()=>{});
  const [status,setStatus]=useState('Waiting to connect'),[error,setError]=useState(''),[attempt,setAttempt]=useState(0),[fontSize,setFontSize]=useState(13);
  const [connected,setConnected]=useState(false);
  const canConnect=row.machine.state==='running'&&row.account.enabled;
  useEffect(()=>{
    if(!canConnect||!mount.current)return;
    let disposed=false;
    setError('');setStatus(isDemo?'Connected · demo session':'Connecting');setConnected(isDemo);
    const terminal=new Terminal({cursorBlink:true,fontSize,disableStdin:!isDemo,fontFamily:'"Geist Mono", ui-monospace, "SF Mono", Menlo, monospace',scrollback:5000,screenReaderMode:true,allowProposedApi:false,
      theme:{background:'#0a0a0a',foreground:'#e5e5e5',cursor:'#ffffff',cursorAccent:'#0a0a0a',selectionBackground:'#ffffff33',black:'#171717',red:'#ef4444',green:'#22c55e',yellow:'#f59e0b',blue:'#38bdf8',magenta:'#a78bfa',cyan:'#22d3ee',white:'#e5e5e5',brightBlack:'#737373',brightRed:'#f87171',brightGreen:'#4ade80',brightYellow:'#fbbf24',brightBlue:'#7dd3fc',brightMagenta:'#c4b5fd',brightCyan:'#67e8f9',brightWhite:'#ffffff'}});
    const fit=new FitAddon();terminal.loadAddon(fit);terminal.open(mount.current);term.current=terminal;
    // Ignore remote clipboard escape sequences. Copy/paste is a local user action.
    terminal.parser.registerOscHandler(52,()=>true);
    let resizeFrame=0;
    const resize=()=>{cancelAnimationFrame(resizeFrame);resizeFrame=requestAnimationFrame(()=>{if(disposed||!mount.current?.clientHeight)return;fit.fit();if(socket.current?.readyState===WebSocket.OPEN)socket.current.send(JSON.stringify({type:'resize',cols:Math.max(10,Math.min(1000,terminal.cols)),rows:Math.max(4,Math.min(500,terminal.rows))}));});};
    resizeTerminal.current=resize;
    const observer=new ResizeObserver(resize);observer.observe(mount.current);resize();if(focusAllowed.current)terminal.focus();
    const onFocus=()=>resize();window.addEventListener('resize',onFocus);
    const encoder=new TextEncoder();
    let input='';
    let dataSubscription:{dispose:()=>void}|undefined,binarySubscription:{dispose:()=>void}|undefined;
    if(isDemo){
      terminal.writeln('\x1b[1;32mInstaBox Panel\x1b[0m  ·  Interactive terminal demo');
      terminal.writeln('This is not a remote connection. Try help, ls, pwd, clear and Ctrl+C.\r\n');
      const prompt=()=>terminal.write('\x1b[32mdemo\x1b[0m:\x1b[34m~/workspace\x1b[0m $ ');
      prompt();
      dataSubscription=terminal.onData(data=>{
        for(const char of data){
          if(char==='\r'){terminal.write('\r\n');const cmd=input.trim();if(cmd==='clear'){terminal.clear();}else if(cmd==='ls'){terminal.writeln('\x1b[34msrc/\x1b[0m  \x1b[34mdocs/\x1b[0m  README.md  \x1b[32mstart.sh\x1b[0m');}else if(cmd==='pwd'){terminal.writeln('/data/home/workspace');}else if(cmd==='help'){terminal.writeln('help · ls · pwd · clear  |  Ctrl+C interrupts · Ctrl+L clears');}else if(cmd){terminal.writeln('Demo mode does not run commands. Connect a real machine for a full shell.');}input='';prompt();}
          else if(char==='\x03'){terminal.write('^C\r\n');input='';prompt();}
          else if(char==='\x0c'){terminal.clear();input='';prompt();}
          else if(char==='\x7f'){if(input.length){input=input.slice(0,-1);terminal.write('\b \b');}}
          else if(char>=' '&&char!=='\x7f'){input+=char;terminal.write(char);}
        }
      });
    }else{
      const url=new URL('/api/accounts/'+row.account.id+'/machines/'+row.machine.id+'/terminal',location.origin);
      url.protocol=url.protocol==='https:'?'wss:':'ws:';
      url.searchParams.set('cols',String(Math.max(10,Math.min(1000,terminal.cols))));
      url.searchParams.set('rows',String(Math.max(4,Math.min(500,terminal.rows))));
      const ws=new WebSocket(url);ws.binaryType='arraybuffer';socket.current=ws;
      ws.onopen=()=>{if(disposed)return;setStatus('Connected');setConnected(true);terminal.options.disableStdin=false;resize();if(focusAllowed.current)terminal.focus();};
      ws.onmessage=event=>{
        if(disposed)return;
        if(typeof event.data!=='string'){terminal.write(new Uint8Array(event.data as ArrayBuffer));return;}
        try{
          const data=JSON.parse(event.data);
          if(data.type==='session')setStatus(data.persistent?'Connected · persistent session':'Connected · temporary session');
          else if(data.type==='exit'){setStatus('Shell exited ('+data.code+')');setConnected(false);terminal.options.disableStdin=true;}
          else if(data.type==='taken'){setStatus('Session opened in another page');setConnected(false);terminal.options.disableStdin=true;}
          else if(data.type==='error'){setStatus('Connection error');setConnected(false);setError('The remote terminal reported an error. Check the machine status and reconnect.');terminal.options.disableStdin=true;ws.close();}
        }catch{setError('Received an unrecognized terminal message.');}
      };
      const send=(bytes:Uint8Array)=>{
        if(ws.readyState!==WebSocket.OPEN)return;
        if(ws.bufferedAmount>512*1024){setError('The network backlog is too large, so the connection was closed. Unsent input will not be replayed.');ws.close(1000,'input backlog');return;}
        ws.send(bytes);
      };
      dataSubscription=terminal.onData(data=>send(encoder.encode(data)));
      binarySubscription=terminal.onBinary(data=>send(Uint8Array.from(data,c=>c.charCodeAt(0))));
      ws.onerror=()=>{if(!disposed){setConnected(false);setError('Could not connect. Check that you are signed in, the machine is running, and the key has machines:write permission.');}};
      ws.onclose=()=>{if(!disposed){setConnected(false);setStatus(s=>s.startsWith('Shell')||s.includes('another page')?s:'Disconnected');terminal.options.disableStdin=true;}};
    }
    terminal.attachCustomKeyEventHandler(event=>{
      if(event.type==='keydown'&&(event.ctrlKey||event.metaKey)&&event.shiftKey&&event.code==='KeyC'){event.preventDefault();void navigator.clipboard.writeText(terminal.getSelection()).catch(()=>setError('Could not copy. Check the browser clipboard permissions.'));return false;}
      if(event.type==='keydown'&&(event.ctrlKey||event.metaKey)&&event.shiftKey&&event.code==='KeyV'){event.preventDefault();void navigator.clipboard.readText().then(text=>terminal.paste(text)).catch(()=>setError('Could not read the clipboard. Use the system paste shortcut.'));return false;}
      return true;
    });
    return()=>{disposed=true;cancelAnimationFrame(resizeFrame);resizeTerminal.current=()=>{};observer.disconnect();window.removeEventListener('resize',onFocus);dataSubscription?.dispose();binarySubscription?.dispose();socket.current?.close(1000,'panel closed');socket.current=null;terminal.dispose();term.current=null;};
  },[canConnect,row.account.id,row.machine.id,attempt]);
  useEffect(()=>{if(term.current)term.current.options.fontSize=fontSize;resizeTerminal.current();},[fontSize,attempt]);
  useEffect(()=>{
    if(minimized){if(windowRef.current?.contains(document.activeElement))term.current?.blur();return;}
    resizeTerminal.current();
    if(active)term.current?.focus();
  },[minimized,active]);
  const sendKey=(value:string)=>{if(isDemo){term.current?.input(value,true);}else if(socket.current?.readyState===WebSocket.OPEN){socket.current.send(new TextEncoder().encode(value));}term.current?.focus();};
  const clipboard=async(paste:boolean)=>{try{if(paste)term.current?.paste(await navigator.clipboard.readText());else await navigator.clipboard.writeText(term.current?.getSelection()||'');term.current?.focus();}catch{setError('Could not access the clipboard. Use a copy and paste method allowed by the browser.');}};
  return <section ref={windowRef} hidden={minimized} role="dialog" aria-modal="false" className={'terminal-dialog floating-terminal'+(floating.maximized?' maximized':'')+(active?' active':'')} aria-labelledby={titleId} style={{...floating.style,zIndex:active?200:100+index}} onPointerDownCapture={onActivate} onFocusCapture={onActivate}>
    <header className="terminal-heading" {...floating.drag} onDoubleClick={event=>{if(!(event.target as HTMLElement).closest('button'))floating.toggleMaximized();}}><div className="terminal-title"><TerminalSquare size={18}/><h2 id={titleId}>{row.machine.name}</h2><span>{isDemo?'Demo':row.account.label}</span></div><div className="terminal-title-actions">
      <button className="terminal-icon" aria-label="Copy selection" onClick={()=>void clipboard(false)}><Copy size={15}/></button><button className="terminal-icon" aria-label="Paste to terminal" onClick={()=>void clipboard(true)}><ClipboardPaste size={15}/></button>
      <button className="terminal-icon" aria-label="Decrease terminal font size" onClick={()=>setFontSize(s=>Math.max(11,s-1))}><Minus size={15}/></button><button className="terminal-icon" aria-label="Increase terminal font size" onClick={()=>setFontSize(s=>Math.min(20,s+1))}><Plus size={15}/></button>
      <button className="terminal-icon" aria-label="Minimize terminal window" title="Minimize and keep the connection" onClick={onMinimize}><PanelBottomClose size={16}/></button>
      <button className="terminal-icon" aria-label={floating.maximized?'Restore terminal window':'Maximize terminal window'} title={floating.maximized?'Restore window':'Maximize to page'} onClick={floating.toggleMaximized}>{floating.maximized?<Minimize2 size={16}/>:<Maximize2 size={16}/>}</button>
      <button className="terminal-icon terminal-close" aria-label="Close terminal" title="Hide and disconnect in 60 seconds; restore from the bottom right meanwhile" onClick={onClose}><X size={20}/></button>
    </div></header>
    {error&&<div className="terminal-error" role="alert">{error}</div>}
    {canConnect?<div className="terminal-mount" ref={mount}/>:<div className="terminal-wait"><TerminalSquare size={34}/><p>Connect to the interactive terminal once the machine is running.</p>{control}</div>}
    <footer className="terminal-footer"><div className="terminal-keys">{[['Ctrl+C','\x03'],['Ctrl+D','\x04'],['Ctrl+L','\x0c'],['Ctrl+R','\x12'],['Ctrl+W','\x17'],['Tab','\t'],['Esc','\x1b'],['↑','\x1b[A'],['↓','\x1b[B']].map(([name,value])=><button key={name} disabled={!canConnect||!connected} onClick={()=>sendKey(value)}>{name}</button>)}</div>
      <div className="terminal-statusbar"><span className={'terminal-state '+(canConnect&&connected?'connected':'disconnected')} role="status"><span className="connection-dot"/>{canConnect?status:'Disconnected · resume or start the machine first'}</span><button className="terminal-reconnect" aria-label="Reconnect terminal" disabled={!canConnect} onClick={()=>setAttempt(current=>current+1)}><RefreshCw size={13}/>{connected?'Reconnect':'Connect again'}</button><span className="terminal-hint">Minimize to keep the connection · × disconnects after 60s</span></div>
    </footer>
    {!floating.maximized&&(['nw','ne','sw','se'] as const).map(corner=><div key={corner} className={'terminal-resize terminal-resize-'+corner} aria-label={'Drag the '+({nw:'top left',ne:'top right',sw:'bottom left',se:'bottom right'}[corner])+' corner to resize the terminal'} {...floating.resize(corner)}/>)}
  </section>;
}
