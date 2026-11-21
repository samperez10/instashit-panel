import { useState, type FormEvent } from 'react';
import { Check, Layers3, LoaderCircle, LockKeyhole, LogIn, Monitor, Moon, ShieldCheck, Sun } from 'lucide-react';
import { api, ApiError, isDemo } from './api';
import type { Session } from '../shared/types';
import { useTheme } from './theme';

export default function AuthScreen({ status, onAuthenticated, refresh }: { status: Session; onAuthenticated: (session: Session) => void; refresh: () => Promise<void> }) {
  const [username, setUsername] = useState(''), [password, setPassword] = useState(''), [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const { choice: themeChoice, cycle: cycleTheme } = useTheme();
  const ThemeIcon = themeChoice === 'dark' ? Moon : themeChoice === 'light' ? Sun : Monitor;
  const themeAction = 'Theme: ' + themeChoice + '. Switch theme.';
  const setup = status.setupRequired;
  async function submit(event: FormEvent) {
    event.preventDefault(); setError('');
    if (setup && password !== confirmation) { setError('The two passwords do not match.'); return; }
    setBusy(true);
    try {
      const session = await api<Session>(setup ? '/api/auth/setup' : '/api/auth/login', { method: 'POST', body: { username, password } });
      setPassword(''); setConfirmation(''); onAuthenticated(session);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not sign in. Try again.');
      if (error instanceof ApiError && ['already_initialized', 'setup_required'].includes(error.code)) await refresh();
    } finally { setBusy(false); }
  }
  return <main className="auth-screen">
    <header className="auth-header">
      <div className="auth-brand"><span className="brand-mark"><Layers3 size={18}/></span><span className="auth-brand-text"><strong>InstaShit</strong><small>PANEL</small></span></div>
      <button className="icon-button theme-toggle auth-theme" aria-label={themeAction} title={themeAction} onClick={cycleTheme}><ThemeIcon size={16}/></button>
    </header>
    <section className="auth-card" aria-labelledby="auth-title">
      <span className="auth-emblem">{setup ? <ShieldCheck size={24}/> : <LockKeyhole size={24}/>}</span>
      <div className="eyebrow">Private workspace</div><h1 id="auth-title">{setup ? 'Set up the administrator' : 'Sign in to your console'}</h1>
      <p className="auth-description">{setup ? 'First run: create your own account and password to manage every machine.' : 'Sign in with the administrator account to continue.'}</p>
      {isDemo && <div className="notice"><span>Demo mode: the login and machine data live only in this page’s memory. Use a sample password.</span></div>}
      <form className="account-form auth-form" onSubmit={submit}>
        <label>Administrator name<input name="username" autoFocus required minLength={3} maxLength={64} autoComplete="username" autoCapitalize="none" spellCheck={false} value={username} disabled={busy} onChange={event=>setUsername(event.target.value)} placeholder="admin"/></label>
        <label>Password<input name="password" type="password" required minLength={setup ? 12 : 1} maxLength={128} autoComplete={setup ? 'new-password' : 'current-password'} value={password} disabled={busy} onChange={event=>setPassword(event.target.value)} placeholder="••••••••••••"/></label>
        {setup && <><p className="field-help">Use at least 12 characters.</p><label>Confirm password<input name="confirm-password" type="password" required minLength={12} maxLength={128} autoComplete="new-password" value={confirmation} disabled={busy} onChange={event=>setConfirmation(event.target.value)} placeholder="••••••••••••"/></label><p className="field-help">The setup page closes after the first account is created. Save the password in a password manager.</p></>}
        {error && <div className="notice error" role="alert">{error}</div>}
        <button className="button primary auth-submit" disabled={busy}>{busy ? <LoaderCircle size={17} className="spin"/> : setup ? <Check size={17}/> : <LogIn size={17}/>} {busy ? 'Verifying…' : setup ? 'Create administrator and continue' : 'Sign in'}</button>
      </form>
    </section>
    <footer className="auth-caption"><span>© {new Date().getFullYear()} InstaShit Panel · Made with ❤️ by xnote12</span></footer>
  </main>;
}
