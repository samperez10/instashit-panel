import { useEffect, useState } from 'react';
import { Maximize2, X } from 'lucide-react';
import type { TerminalWindow } from './useTerminalWindows';

export default function TerminalDock({ windows, restore, close }: {
  windows: TerminalWindow[]; restore: (id: string) => void; close: (id: string) => void;
}) {
  const [now, setNow] = useState(Date.now);
  const counting = windows.some(item => item.closeAt !== null);
  useEffect(() => {
    if (!counting) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [counting]);
  if (!windows.length) return null;
  return <aside className="terminal-dock" aria-label="Minimized terminals">
    {windows.map(({ row, closeAt }) => <div key={row.machine.id} className={'terminal-dock-item' + (closeAt !== null ? ' closing' : '')}>
      <button className="terminal-dock-restore" aria-label={'Restore terminal for ' + row.machine.name}
        title={row.machine.name + ' · ' + row.account.label + (closeAt === null ? ' · minimized, click to restore' : ' · restore within 60 seconds to cancel disconnect')}
        onClick={() => restore(row.machine.id)}>
        <span className="terminal-dock-square"><Maximize2 size={17}/></span>
        <span className="terminal-dock-label"><strong>{row.machine.name}</strong><small>{closeAt === null ? 'Minimized' : Math.max(0, Math.min(60, Math.ceil((closeAt - now) / 1000))) + 's to disconnect'}</small></span>
      </button>
      <button className="terminal-dock-close" aria-label={'Disconnect terminal for ' + row.machine.name + ' now'} title="Disconnect now and remove the window" onClick={() => close(row.machine.id)}><X size={14}/></button>
    </div>)}
  </aside>;
}
