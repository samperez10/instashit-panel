import { useEffect, useState, type FormEvent } from 'react';
import { Check, LoaderCircle, Send } from 'lucide-react';
import { api, isDemo } from './api';
import type { TelegramStatus } from '../shared/telegram';

export default function TelegramForm() {
  const [status, setStatus] = useState<TelegramStatus | null>(null);
  const [token, setToken] = useState(''), [chatId, setChatId] = useState(''), [notifyOffline, setNotifyOffline] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [confirm, setConfirm] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void api<TelegramStatus>('/api/telegram').then(value => {
      if (!cancelled) { setStatus(value); setChatId(value.chatId); setNotifyOffline(value.notifyOffline); }
    }).catch(error => { if (!cancelled) setError(error instanceof Error ? error.message : 'Could not load the configuration. Refresh the page and try again.'); });
    return () => { cancelled = true; };
  }, []);
  async function save(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError('');
    try {
      const next = await api<TelegramStatus>('/api/telegram', { method: 'PUT', body: { botToken: token, chatId: chatId.trim(), notifyOffline } });
      setStatus(next); setToken('');
    } catch (error) { setError(error instanceof Error ? error.message : 'Could not save. Check the token and chat ID and try again.'); }
    finally { setBusy(false); }
  }
  async function disconnect() {
    setBusy(true); setError('');
    try {
      const result = await api<{ warning: string }>('/api/telegram', { method: 'DELETE', body: {} });
      setStatus(current => current && { ...current, enabled: false, tokenRequired: true, username: '', chatId: '', notifyOffline: false });
      setToken(''); setChatId(''); setNotifyOffline(false); setConfirm(false);
      if (result.warning) setError(result.warning);
    } catch (error) { setError(error instanceof Error ? error.message : 'Could not disconnect. Try again.'); }
    finally { setBusy(false); }
  }
  return <section className="settings-page" aria-label="Telegram bot">
    {isDemo && <div className="notice">Demo mode only shows the settings. It never contacts a bot or sends messages.</div>}
    {error && <div className="notice error" role="alert">{error}</div>}
    {!status ? <div className="settings-card"><p className="field-help">Loading configuration…</p></div> : <form className="account-form telegram-form settings-card" onSubmit={save}>
      {status.enabled && <div className="notice telegram-connected"><Check size={17}/>Bound to @{status.username} · {status.chatId}</div>}
      <label>Bot token<input type="password" autoComplete="new-password" value={token} required={status.tokenRequired} disabled={busy} placeholder={status.enabled ? status.tokenRequired ? 'Re-enter the original bot token to restore the binding' : 'Leave blank to keep the saved token; disconnect before switching bots' : 'Create a bot with @BotFather and paste its token'} onChange={event => setToken(event.target.value)}/></label>
      <label>Private chat ID<input inputMode="numeric" pattern="[1-9][0-9]{0,15}" required value={chatId} disabled={busy} onChange={event => setChatId(event.target.value)} placeholder="Your numeric Telegram user ID"/></label>
      <p className="field-help">Send /start to your bot first, then enter your own numeric user ID (for example from @userinfobot). Do not enter the bot’s ID: that is the number before the colon in the bot token. Groups and other users are ignored.</p>
      <label className="checkbox-label"><input type="checkbox" checked={notifyOffline} disabled={busy} onChange={event => setNotifyOffline(event.target.checked)}/>Alert me when a machine goes offline (off by default)</label>
      <p className="field-help">Enabled accounts are checked every minute. The first check sets the baseline; after that you are alerted when a running machine becomes suspended, stopped or errored. The same offline episode is never repeated, and a failed API query is not treated as an outage.</p>
      {status.enabled && status.tokenRequired && <div className="notice">The stored bot credential cannot be read. Re-enter the original token and save; no extra Cloudflare secret is needed.</div>}
      {status.lastError && <div className="notice error">Last notification check: {status.lastError}</div>}
      <div className="telegram-commands"><strong>Start with the buttons</strong><span>Send <code>/start</code> or <code>/accounts</code>, then choose account → machine → action. Long IDs never need to be typed.</span><span>Suspend asks for confirmation. Offline alerts include direct Resume/Start and Refresh buttons.</span><span>View public ports, snapshots, keepalive, and copy IDs directly in chat. The command menu installs when you save.</span><details><summary>Manual commands</summary><code>/machines accountID</code><br/><code>/status accountID machineID</code><br/><code>/resume accountID machineID</code><br/><code>/suspend accountID machineID</code><br/><code>/wake accountID machineID</code><br/><code>/keepalive accountID machineID</code><br/><code>/metrics accountID machineID</code><br/><code>/ports accountID machineID</code><br/><code>/snapshots accountID</code><br/><code>/release accountID machineID</code><br/><code>/activity</code><br/><code>/notifications on</code></details></div>
      <div className="dialog-footer">{status.enabled && <button className="text-button danger-text" type="button" disabled={busy} onClick={() => setConfirm(true)}>Disconnect</button>}<button className="button primary" disabled={busy}>{busy ? <LoaderCircle size={16} className="spin"/> : <Send size={16}/>}{status.enabled ? 'Save bot settings' : 'Connect bot'}</button></div>
      {confirm && <div className="delete-confirm"><p>Disconnecting stops Telegram control and alerts. Keepalive is not affected.</p><button type="button" className="button danger" disabled={busy} onClick={() => void disconnect()}>Disconnect bot</button><button type="button" className="button subtle" onClick={() => setConfirm(false)}>Cancel</button></div>}
    </form>}
  </section>;
}
