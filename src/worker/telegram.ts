import type { TelegramStatus } from '../shared/telegram';
import { actionLabels, actionSourceLabels, stateLabels, type Machine, type ActionType } from '../shared/types';
import { maxPublicPorts, publicPortUrl } from '../shared/ports';
import { automationDataKey, decryptAutomation, encryptAutomation, enableAutomation, isDatabaseCredential, migrateAutomation, type AutomationEnv } from './automation';
import { decryptKey } from './crypto';
import { digest, encode } from './password';
import { database, ensureDatabase, isMissingPanelTable } from './schema';
import { PanelError } from './errors';
import { type AccountRow, type ActionRow } from './db';
import { Instabox, type Fetcher } from './instabox';
import { applyOperation, createAction } from './actions';
import { keepaliveSettings, releaseKeepalive, saveKeepalive } from './keepalive';
import { runLeftMinutes } from '../shared/keepalive';
import { fetchMachineMetrics, fetchMachineProcesses } from './monitor';
import { formatBytes, formatRate } from '../shared/monitor';

interface BotRow {
  id: number; username: string; chat_id: string; token_ciphertext: string; token_iv: string;
  webhook_hash: string; notify_offline: number; last_error: string; updated_at: string;
}
interface TelegramMessage { message_id?: number; text?: string; date?: number; from?: { id: number; is_bot?: boolean }; chat: { id: number; type: string } }
interface TelegramCallback { id: string; data?: string; from?: { id: number; is_bot?: boolean }; message?: TelegramMessage }
interface TelegramUpdate { update_id: number; message?: TelegramMessage; callback_query?: TelegramCallback }
interface Button { text: string; command?: string; copy?: string; url?: string }
interface Reply { text: string; buttons?: Button[][]; html?: boolean }
interface ButtonRow { command: string; request_id: string }
interface WatchRow { machine_id: string; account_id: string; state: string; pending_text: string | null }
interface KeepaliveRow { machine_id: string; mode: string; last_result: string; last_error: string; lease_expires_at: string; last_kind: string; run_left_minutes: number | null; cooldown_until: string }
const defaultFetcher: Fetcher = (input, init) => fetch(input, init);
const ongoing = ['submitting', 'queued', 'running', 'unknown'];
const label = (value: string) => value.replace(/[\r\n\u0000-\u001f]/g, ' ').slice(0, 80);
const html = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const safeLabel = (value: string) => html(label(value));
const stateIcon = (state: string) => (({ running: '🟢', suspended: '🟡', stopped: '⚪', error: '🔴', deleted: '⚫' } as Record<string, string>)[state] || '🔄');
const button = (text: string, command: string): Button => ({ text, command });
const copyButton = (text: string, value: string): Button => ({ text, copy: value });
const linkButton = (text: string, url: string): Button => ({ text, url });
const homeButtons = () => [[button('Accounts', '/accounts'), button('Activity', '/activity')], [button('Alerts', '/notifications')]];
const machineButtons = (accountId: string, machineId: string, state?: string, busy = false): Button[][] => {
  const top: Button[] = [];
  if (!busy && state === 'running') top.push(button('⏸ Suspend', '/confirm-suspend ' + accountId + ' ' + machineId));
  else if (!busy && state === 'suspended') top.push(button('▶ Resume', '/resume ' + accountId + ' ' + machineId));
  else if (!busy && state === 'stopped') top.push(button('▶ Start', '/start-machine ' + accountId + ' ' + machineId));
  top.push(copyButton('Copy ID', machineId));
  return [
    top,
    [button('Metrics', '/metrics ' + accountId + ' ' + machineId), button('Keepalive', '/keepalive ' + accountId + ' ' + machineId), button('Ports', '/ports ' + accountId + ' ' + machineId)],
    [button('Refresh', '/status ' + accountId + ' ' + machineId), button('‹ Machines', '/machines ' + accountId), button('Accounts', '/accounts')],
  ];
};
const utc = (value: string) => new Date(value).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
const shortTime = (value: string) => new Date(value).toISOString().slice(11, 16) + ' UTC';
const ago = (value: string) => {
  const s = Math.max(0, Math.floor((Date.now() - Date.parse(value)) / 1000));
  if (!Number.isFinite(s)) return '';
  return s < 60 ? 'just now' : s < 3600 ? Math.floor(s / 60) + 'm ago' : s < 86400 ? Math.floor(s / 3600) + 'h ago' : Math.floor(s / 86400) + 'd ago';
};
const sizeLabel = (bytes: number) => bytes >= 1024 ** 3 ? (bytes / 1024 ** 3).toFixed(2) + ' GiB' : (bytes / 1024 ** 2).toFixed(1) + ' MiB';

async function keyboard(db: D1Database, bot: BotRow, rows: Button[][]) {
  const statements = [db.prepare('DELETE FROM insb_telegram_buttons WHERE expires_at<? OR webhook_hash<>?').bind(Date.now(), bot.webhook_hash)];
  const inline_keyboard = rows.map(row => row.map(item => {
    if (item.copy !== undefined) return { text: item.text, copy_text: { text: item.copy.slice(0, 256) } };
    if (item.url !== undefined) return { text: item.text, url: item.url };
    const token = crypto.randomUUID().replace(/-/g, '');
    statements.push(db.prepare('INSERT INTO insb_telegram_buttons (token,command,request_id,webhook_hash,expires_at) VALUES (?,?,?,?,?)')
      .bind(token, item.command!, crypto.randomUUID(), bot.webhook_hash, Date.now() + 7 * 86400000));
    return { text: item.text, callback_data: 'ib:' + token };
  }));
  await db.batch(statements);
  return { inline_keyboard };
}

class Telegram {
  constructor(private token: string, private fetcher: Fetcher = defaultFetcher) {}
  async request(method: string, body: Record<string, unknown> = {}): Promise<any> {
    let response: Response;
    try {
      response = await this.fetcher('https://api.telegram.org/bot' + this.token + '/' + method, {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(8000),
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
    } catch (error) {
      if (error instanceof PanelError && error.code === 'automation_budget') throw error;
      throw new PanelError(502, 'telegram_unreachable', 'Telegram is unreachable right now. Try again shortly.', true);
    }
    const data = await response.json().catch(() => null) as any;
    if (!response.ok || data?.ok !== true) {
      const description = String(data?.description || '').toLowerCase();
      if (response.status === 401 || description.includes('unauthorized'))
        throw new PanelError(400, 'invalid_bot_token', 'Telegram rejected the bot token. Copy the full token from BotFather again.');
      if (description.includes('chat not found') || description.includes('peer_id_invalid'))
        throw new PanelError(400, 'telegram_chat_not_found', 'Telegram cannot find that chat. Open the bot in Telegram, tap Start, then enter your numeric user ID again.');
      if (description.includes('blocked'))
        throw new PanelError(400, 'telegram_blocked', 'That Telegram account has blocked the bot. Unblock it, send /start, and save again.');
      if (description.includes("can't initiate conversation") || description.includes('bot can\'t initiate conversation'))
        throw new PanelError(400, 'telegram_start_required', 'Send /start to the bot from your Telegram account first, then save again.');
      if (method === 'setWebhook')
        throw new PanelError(502, 'telegram_webhook_failed', 'Telegram rejected the webhook URL. Check that the panel is on a public HTTPS address and retry.', true);
      throw new PanelError(502, 'telegram_request_failed', 'Telegram rejected the request. Check the bot token and chat ID, send /start to the bot once, and retry.', true);
    }
    return data.result;
  }
  async reply(db: D1Database, bot: BotRow, reply: Reply, messageId?: number) {
    const reply_markup = reply.buttons ? await keyboard(db, bot, reply.buttons) : { inline_keyboard: [] };
    const body = { chat_id: bot.chat_id, text: reply.text, ...(reply.html ? { parse_mode: 'HTML' } : {}), reply_markup, link_preview_options: { is_disabled: true } };
    if (messageId !== undefined) {
      try { await this.request('editMessageText', { ...body, message_id: messageId }); return; }
      catch { /* Deleted or uneditable messages can still receive a fresh reply. */ }
    }
    await this.request('sendMessage', body);
  }
}
async function botRow(db: D1Database) { return db.prepare('SELECT * FROM insb_telegram WHERE id=1').first<BotRow>(); }
async function storedBotToken(env: AutomationEnv, row: BotRow): Promise<string> {
  const token = await decryptAutomation(env, row.token_ciphertext, row.token_iv, 'telegram:1');
  if (!isDatabaseCredential(row.token_ciphertext)) {
    await ensureDatabase(database(env));
    const encrypted = await encryptAutomation(env, token, 'telegram:1');
    await env.DB.prepare('UPDATE insb_telegram SET token_ciphertext=?,token_iv=? WHERE id=1 AND token_ciphertext=? AND token_iv=?')
      .bind(encrypted.ciphertext, encrypted.iv, row.token_ciphertext, row.token_iv).run();
  }
  return token;
}
async function botClient(env: AutomationEnv, row: BotRow, fetcher?: Fetcher) {
  return new Telegram(await storedBotToken(env, row), fetcher);
}
export async function telegramStatus(env: AutomationEnv, dataKey?: string): Promise<TelegramStatus> {
  await ensureDatabase(database(env));
  if (dataKey) await migrateAutomation(env, dataKey);
  const row = await botRow(env.DB);
  let tokenRequired = !row;
  if (row) {
    try { await storedBotToken(env, row); }
    catch (error) {
      if (!(error instanceof PanelError && ['legacy_automation_credentials', 'automation_key_missing', 'automation_key_invalid', 'credential_decryption'].includes(error.code))) throw error;
      tokenRequired = true;
    }
  }
  return { tokenRequired, enabled: Boolean(row), username: row?.username || '', chatId: row?.chat_id || '',
    notifyOffline: Boolean(row?.notify_offline), lastError: row?.last_error || '' };
}
const botCommands = [
  { command: 'start', description: 'Open the control panel' },
  { command: 'accounts', description: 'Connected accounts' },
  { command: 'machines', description: 'Machines in an account' },
  { command: 'status', description: 'Machine details and actions' },
  { command: 'resume', description: 'Resume a suspended machine' },
  { command: 'suspend', description: 'Suspend a running machine' },
  { command: 'wake', description: 'Wake and renew lease' },
  { command: 'keepalive', description: 'Keepalive status and controls' },
  { command: 'metrics', description: 'CPU, memory, traffic and top processes' },
  { command: 'ports', description: 'Public HTTPS ports for a machine' },
  { command: 'snapshots', description: 'Saved snapshots for an account' },
  { command: 'release', description: 'Drop the active lease' },
  { command: 'activity', description: 'Recent operations' },
  { command: 'notifications', description: 'Offline alert settings' },
  { command: 'help', description: 'Available commands' },
];
export async function saveTelegram(env: AutomationEnv, value: unknown, origin: string, dataKey: string, fetcher?: Fetcher) {
  await ensureDatabase(database(env));
  const body = value as { botToken?: unknown; chatId?: unknown; notifyOffline?: unknown } | null;
  if (!body || typeof body.chatId !== 'string' || !/^[1-9]\d{0,15}$/.test(body.chatId) || typeof body.notifyOffline !== 'boolean')
    throw new PanelError(400, 'invalid_telegram', 'Enter the numeric ID of your private chat and choose whether alerts are on.');
  const previous = await botRow(env.DB);
  const suppliedToken = typeof body.botToken === 'string' ? body.botToken.trim() : '';
  let oldToken = '';
  if (previous) {
    try { oldToken = await storedBotToken(env, previous); }
    catch (error) {
      if (!(error instanceof PanelError && ['legacy_automation_credentials', 'automation_key_missing', 'credential_decryption'].includes(error.code))) throw error;
      if (!suppliedToken) throw new PanelError(400, 'telegram_token_required', 'Re-enter the original bot token to save. No extra Cloudflare secret is needed.');
    }
  }
  const token = suppliedToken || oldToken;
  if (!/^\d{5,20}:[A-Za-z0-9_-]{20,100}$/.test(token)) throw new PanelError(400, 'invalid_bot_token', 'Enter the full bot token from BotFather.');
  if (previous && oldToken && token !== oldToken) throw new PanelError(409, 'bot_already_bound', 'Disconnect the current bot before switching to another one.');
  const telegram = new Telegram(token, fetcher);
  const identity = await telegram.request('getMe');
  if (!identity?.is_bot || typeof identity.username !== 'string') throw new PanelError(502, 'invalid_bot', 'Telegram did not confirm this bot.');
  if (previous && !oldToken && identity.username !== previous.username) throw new PanelError(409, 'bot_already_bound', 'Use the original bot token to restore an existing binding, or disconnect before switching bots.');
  if (String(identity.id) === body.chatId)
    throw new PanelError(400, 'bot_chat_id', 'That is the bot ID, not your user ID. Use the number @userinfobot gives you; the bot ID is the prefix before the colon in the token.');
  const chat = await telegram.request('getChat', { chat_id: body.chatId });
  if (chat?.type !== 'private' || String(chat.id) !== body.chatId) throw new PanelError(400, 'private_chat_required', 'Bind only your own private chat. Groups and channels are not supported.');
  await enableAutomation(env, dataKey);
  const webhookSecret = encode(crypto.getRandomValues(new Uint8Array(32))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const encrypted = await encryptAutomation(env, token, 'telegram:1');
  await telegram.request('setWebhook', { url: origin + '/api/telegram/webhook', secret_token: webhookSecret, allowed_updates: ['message', 'callback_query'], max_connections: 5 });
  // The command menu is a convenience; a failure must not break the binding.
  await telegram.request('setMyCommands', { commands: botCommands, scope: { type: 'chat', chat_id: Number(body.chatId) } }).catch(() => {});
  try {
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM insb_machine_watch WHERE NOT EXISTS
        (SELECT id FROM insb_telegram WHERE id=1 AND chat_id=? AND notify_offline=?)`)
        .bind(body.chatId, Number(body.notifyOffline)),
      env.DB.prepare(`INSERT INTO insb_telegram (id,username,chat_id,token_ciphertext,token_iv,webhook_hash,notify_offline,updated_at)
        VALUES (1,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET username=excluded.username,chat_id=excluded.chat_id,
        token_ciphertext=excluded.token_ciphertext,token_iv=excluded.token_iv,webhook_hash=excluded.webhook_hash,
        notify_offline=excluded.notify_offline,last_error='',updated_at=excluded.updated_at`)
        .bind(identity.username, body.chatId, encrypted.ciphertext, encrypted.iv, await digest(webhookSecret), Number(body.notifyOffline), new Date().toISOString()),
    ]);
  } catch {
    try { await telegram.request('deleteWebhook', { drop_pending_updates: false }); } catch {}
    throw new PanelError(503, 'telegram_binding_incomplete', 'The webhook was set but the database save did not finish. Re-save the binding; an unsaved webhook grants no control.', true);
  }
  return telegramStatus(env);
}
export async function removeTelegram(env: AutomationEnv, fetcher?: Fetcher) {
  await ensureDatabase(database(env));
  const row = await botRow(env.DB);
  let warning = '';
  if (row) {
    try { await (await botClient(env, row, fetcher)).request('deleteWebhook', { drop_pending_updates: true }); }
    catch { warning = 'The local binding is removed. Telegram did not confirm webhook removal; revoke the old token in BotFather if needed.'; }
  }
  await env.DB.batch([env.DB.prepare('DELETE FROM insb_telegram'), env.DB.prepare('DELETE FROM insb_machine_watch'), env.DB.prepare('DELETE FROM insb_telegram_updates'), env.DB.prepare('DELETE FROM insb_telegram_buttons')]);
  return { ok: true, warning };
}
async function findAccount(db: D1Database, reference: string) {
  const matches = await db.prepare('SELECT * FROM insb_accounts WHERE deleted_at IS NULL AND (id=? OR label=?) LIMIT 2').bind(reference, reference).all<AccountRow>();
  if (matches.results.length !== 1) throw new PanelError(400, 'account_reference', 'No unique account matches that. Use /accounts and the full account ID.');
  const account = matches.results[0];
  if (!account.enabled) throw new PanelError(409, 'account_disabled', 'This account is disabled. Enable it in the panel first.');
  return account;
}
async function submitAction(env: AutomationEnv, account: AccountRow, remote: Instabox, machine: Machine, type: ActionType, requestId: string) {
  let action = await env.DB.prepare('SELECT * FROM insb_actions WHERE id=?').bind(requestId).first<ActionRow>();
  if (!action) {
    const expected = type === 'resume' ? 'suspended' : type === 'start' ? 'stopped' : 'running';
    if (machine.state !== expected || machine.operationId)
      return '<b>' + safeLabel(machine.name) + '</b> is ' + stateLabels[machine.state].toLowerCase() + ' — ' + actionLabels[type].toLowerCase() + ' does not apply.';
    action = (await createAction(env.DB, account.id, machine, type, requestId, 'telegram')).action;
  }
  if (!action || action.account_id !== account.id || action.machine_id !== machine.id || action.type !== type)
    throw new PanelError(409, 'idempotency_conflict', 'That request ID belongs to another operation. Send the command again.');
  if (!action.operation_id && ongoing.includes(action.state)) {
    try { await applyOperation(env.DB, action, await remote.change(machine.id, type, 'panel-' + action.id)); }
    catch (error) {
      const failure = error instanceof PanelError ? error : new PanelError(502, 'submission_uncertain', 'The result is unconfirmed.');
      await env.DB.prepare("UPDATE insb_actions SET state=?,error_code=?,error_message=?,updated_at=? WHERE id=? AND state IN ('submitting','unknown')")
        .bind(failure.status >= 500 ? 'unknown' : 'failed', failure.code, failure.message, new Date().toISOString(), action.id).run();
    }
    action = (await env.DB.prepare('SELECT * FROM insb_actions WHERE id=?').bind(requestId).first<ActionRow>())!;
  }
  const icon = action.state === 'succeeded' ? '✅' : action.state === 'failed' ? '❌' : action.state === 'unknown' ? '⚠️' : '⏳';
  const description = action.state === 'succeeded' ? 'done' : action.state === 'failed' ? 'failed: ' + html(label(action.error_message || '')) : action.state === 'unknown' ? 'unconfirmed — retry in panel activity log' : 'accepted and running';
  const keepalive = type === 'suspend' && await env.DB.prepare("SELECT machine_id FROM insb_keepalive WHERE machine_id=? AND mode<>'off'").bind(machine.id).first();
  return icon + ' <b>' + actionLabels[type] + ' · ' + safeLabel(machine.name) + '</b>\n' + description + (keepalive ? '\n<i>Keepalive is on — it may wake inside its window.</i>' : '');
}
const help = '<b>InstaShit Panel</b>\n<i>Private machine console</i>\n\n<blockquote><b>/accounts</b> — accounts &amp; machines\n<b>/status</b> &lt;account&gt; &lt;machine&gt; — details &amp; actions\n<b>/metrics</b> — CPU, RAM, traffic &amp; processes\n<b>/keepalive</b> — lease &amp; rotation\n<b>/ports</b> — public HTTPS ports\n<b>/snapshots</b> — saved snapshots\n<b>/activity</b> — recent operations\n<b>/notifications</b> — offline alerts</blockquote>';
async function keepaliveRow(db: D1Database, machineId: string) {
  return db.prepare(`SELECT k.machine_id,k.mode,k.last_result,k.last_error,r.lease_expires_at,r.last_kind,r.run_left_minutes,r.cooldown_until
    FROM insb_keepalive k LEFT JOIN insb_keepalive_runtime r ON r.machine_id=k.machine_id WHERE k.machine_id=?`)
    .bind(machineId).first<KeepaliveRow>();
}
async function command(env: AutomationEnv, bot: BotRow, text: string, requestId: string, fetcher?: Fetcher): Promise<Reply> {
  const [raw, ...args] = text.trim().split(/\s+/);
  const name = raw.split('@')[0].toLowerCase();
  if (['/start', '/help'].includes(name)) return { text: help, html: true, buttons: homeButtons() };
  if (name === '/activity') {
    const rows = await env.DB.prepare(`SELECT a.*,s.source FROM insb_actions a LEFT JOIN insb_action_sources s ON s.action_id=a.id
      ORDER BY a.created_at DESC LIMIT 6`).all<ActionRow & { source: string }>();
    const buttons = [[button('Refresh', '/activity'), button('‹ Accounts', '/accounts')]];
    const items = rows.results.map(row => {
      const icon = row.state === 'succeeded' ? '✅' : row.state === 'failed' ? '❌' : row.state === 'unknown' ? '⚠️' : '⏳';
      const time = ago(row.created_at);
      return icon + ' <b>' + safeLabel(row.machine_name) + '</b> · ' + actionLabels[row.type as ActionType] +
        '\n<i>' + setState(row.state) + ' · ' + actionSourceLabels[(row.source || 'unknown') as keyof typeof actionSourceLabels] + (time ? ' · ' + time : '') + '</i>' +
        (row.error_message ? '\n' + html(label(row.error_message)) : '');
    }).join('\n\n');
    return { html: true, text: '<b>Recent activity</b>\n\n' + (items ? '<blockquote>' + items + '</blockquote>' : '<i>No activity yet.</i>'), buttons };
  }
  if (name === '/accounts') {
    const page = Number(args[0] || '1');
    if (!Number.isSafeInteger(page) || page < 1 || page > 100000) return { text: 'Page must be an integer from 1 to 100000.', buttons: homeButtons() };
    const accounts = await env.DB.prepare('SELECT * FROM insb_accounts WHERE deleted_at IS NULL ORDER BY created_at,id LIMIT 11 OFFSET ?').bind((page - 1) * 10).all<AccountRow>();
    const selected = accounts.results.slice(0, 10);
    const hasMore = accounts.results.length > 10;
    const buttons = selected.filter(account => account.enabled).map(account => [button(label(account.label), '/machines ' + account.id)]);
    const pages = [...(page > 1 ? [button('‹ Previous', '/accounts ' + (page - 1))] : []), ...(hasMore ? [button('Next ›', '/accounts ' + (page + 1))] : [])];
    if (pages.length) buttons.push(pages);
    buttons.push([button('Activity', '/activity'), button('Alerts', '/notifications')]);
    const header = '<b>Accounts</b>' + (page > 1 || hasMore ? ' · page ' + page : '');
    const list = selected.map(account => (account.enabled ? '🟢 ' : '⚪ ') + '<b>' + safeLabel(account.label) + '</b>' + (account.enabled ? '' : ' · <i>disabled</i>')).join('\n');
    return { html: true, text: header + '\n\n' + (list || '<i>No accounts connected. Add one in the panel first.</i>'), buttons };
  }
  if (name === '/notifications') {
    if (!args[0]) {
      return {
        html: true,
        text: '<b>Offline alerts</b>\n\n<blockquote><b>Status</b>: ' + (bot.notify_offline ? 'On' : 'Off') + '\n<b>Trigger</b>: Running → Suspended, Stopped, or Error</blockquote>',
        buttons: [[button(bot.notify_offline ? 'Turn off' : 'Turn on', '/notifications ' + (bot.notify_offline ? 'off' : 'on'))], [button('‹ Accounts', '/accounts')]],
      };
    }
    if (!['on', 'off'].includes(args[0])) return { text: 'Usage: /notifications on or /notifications off', buttons: homeButtons() };
    const enabled = Number(args[0] === 'on');
    await env.DB.batch([
      env.DB.prepare('DELETE FROM insb_machine_watch WHERE EXISTS(SELECT id FROM insb_telegram WHERE id=1 AND webhook_hash=? AND notify_offline<>?)').bind(bot.webhook_hash, enabled),
      env.DB.prepare('UPDATE insb_telegram SET notify_offline=? WHERE id=1 AND webhook_hash=? AND notify_offline<>?').bind(enabled, bot.webhook_hash, enabled),
    ]);
    return { html: true, text: args[0] === 'on' ? '🔔 <b>Offline alerts on</b>\nFirst check sets the baseline; alerts fire once per outage.' : '🔕 <b>Offline alerts off</b>', buttons: homeButtons() };
  }
  if (!['/machines', '/snapshots', '/status', '/metrics', '/ports', '/resume', '/suspend', '/start-machine', '/confirm-suspend', '/wake', '/keepalive', '/keepalive-set', '/release', '/confirm-release'].includes(name))
    return { text: help, html: true, buttons: homeButtons() };
  if (!args[0]) return command(env, bot, '/accounts', requestId, fetcher);
  if (!['/machines', '/snapshots'].includes(name) && !args[1]) return command(env, bot, '/machines ' + args[0], requestId, fetcher);
  const [account, dataKey] = await Promise.all([findAccount(env.DB, args[0]), automationDataKey(env)]);
  const remote = new Instabox(await decryptKey(account.key_ciphertext, account.key_iv, dataKey, account.id), fetcher);
  if (name === '/machines') {
    const page = Number(args[1] || '1');
    if (!Number.isSafeInteger(page) || page < 1 || page > 100000) return { text: 'Page must be an integer from 1 to 100000.', buttons: homeButtons() };
    const [allMachines, activeKa] = await Promise.all([
      remote.list(),
      env.DB.prepare("SELECT machine_id FROM insb_keepalive WHERE mode<>'off'").all<{ machine_id: string }>(),
    ]);
    const machines = allMachines.filter(machine => machine.state !== 'deleted').sort((a, b) => a.name.localeCompare(b.name));
    const kaSet = new Set(activeKa.results.map(item => item.machine_id));
    const totalPages = Math.max(1, Math.ceil(machines.length / 8));
    const selected = machines.slice((page - 1) * 8, page * 8);
    const running = machines.filter(m => m.state === 'running').length;
    const buttons = selected.map(machine => [button(stateIcon(machine.state) + ' ' + label(machine.name) + (kaSet.has(machine.id) ? ' · ♥' : ''), '/status ' + account.id + ' ' + machine.id)]);
    const pages = [...(page > 1 ? [button('‹ Previous', '/machines ' + account.id + ' ' + (page - 1))] : []), ...(machines.length > page * 8 ? [button('Next ›', '/machines ' + account.id + ' ' + (page + 1))] : [])];
    if (pages.length) buttons.push(pages);
    buttons.push([button('Snapshots', '/snapshots ' + account.id), button('Refresh', '/machines ' + account.id + ' ' + page)]);
    buttons.push([button('‹ Accounts', '/accounts')]);
    const summary = machines.length + (machines.length === 1 ? ' machine' : ' machines') + (running ? ' · ' + running + ' running' : '') + (totalPages > 1 || page > 1 ? ' · page ' + page + '/' + totalPages : '');
    const list = selected.map(machine => stateIcon(machine.state) + ' <b>' + safeLabel(machine.name) + '</b> — ' + stateLabels[machine.state] + (kaSet.has(machine.id) ? ' · ♥' : '') +
      '\n<i>' + machine.spec.vcpus + ' vCPU · ' + machine.spec.memMiB / 1024 + ' GB</i>').join('\n\n');
    return { html: true, text: '<b>' + safeLabel(account.label) + '</b>\n<i>' + summary + '</i>\n\n' + (list || '<i>No machines on this page.</i>'), buttons };
  }
  if (name === '/snapshots') {
    let raw: any;
    try { raw = await remote.request('/v1/snapshots'); }
    catch (error) {
      const msg = error instanceof PanelError && error.code === 'insufficient_scope'
        ? 'Viewing snapshots requires <code>images:read</code> on this API key.'
        : error instanceof PanelError ? html(error.message) : 'Could not load snapshots.';
      return { html: true, text: '<b>Snapshots · ' + safeLabel(account.label) + '</b>\n\n' + msg, buttons: [[button('‹ Machines', '/machines ' + account.id)]] };
    }
    const items = (Array.isArray(raw?.snapshots) ? raw.snapshots : []).slice(0, 8);
    const totalBytes = items.reduce((sum: number, s: any) => sum + (Number(s.rootSizeBytes) || 0) + (Number(s.dataSizeBytes) || 0), 0);
    const iconFor = (s: string) => s === 'ready' ? '🟢' : s === 'failed' ? '🔴' : '🟡';
    const stateText = (s: string) => s === 'ready' ? 'Ready' : s === 'failed' ? 'Failed' : 'Saving';
    const body = items.length ? '<blockquote>' + items.map((s: any) => {
      const bytes = (Number(s.rootSizeBytes) || 0) + (Number(s.dataSizeBytes) || 0);
      return iconFor(s.status) + ' <b>' + safeLabel(String(s.name || s.id)) + '</b> · ' + stateText(s.status) +
        '\n<i>' + sizeLabel(bytes) + (s.createdAt ? ' · ' + ago(s.createdAt) : '') + '</i>';
    }).join('\n\n') + '</blockquote>' : '<i>No snapshots yet.</i>';
    return {
      html: true,
      text: '<b>Snapshots · ' + safeLabel(account.label) + '</b>' + (items.length ? '\n<i>' + items.length + (items.length === 1 ? ' snapshot' : ' snapshots') + ' · ' + sizeLabel(totalBytes) + '</i>' : '') + '\n\n' + body,
      buttons: [[button('Refresh', '/snapshots ' + account.id), button('‹ Machines', '/machines ' + account.id)]],
    };
  }
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(args[1])) return { text: 'That machine ID is not valid.', buttons: homeButtons() };
  const [pending, initialMachine, ka] = await Promise.all([
    env.DB.prepare("SELECT * FROM insb_actions WHERE account_id=? AND machine_id=? AND state IN ('submitting','queued','running','unknown') ORDER BY created_at DESC LIMIT 1").bind(account.id, args[1]).first<ActionRow>(),
    remote.machine(args[1]),
    ['/status', '/keepalive', '/release', '/confirm-release', '/confirm-suspend'].includes(name) ? keepaliveRow(env.DB, args[1]) : Promise.resolve(null),
  ]);
  let machine = initialMachine;
  if (pending?.operation_id) {
    const op = await remote.operation(pending.operation_id, 0);
    await applyOperation(env.DB, pending, op);
    if (op.state === 'succeeded' || op.state === 'failed') machine = await remote.machine(args[1]);
  }
  const buttons = machineButtons(account.id, machine.id, machine.state, Boolean(machine.operationId));
  if (name === '/status') {
    const left = machine.state === 'running' ? runLeftMinutes(machine) : null;
    const cooldown = machine.cooldownUntil && Date.parse(machine.cooldownUntil) > Date.now() ? utc(machine.cooldownUntil) : '';
    const leaseLive = Boolean(ka?.lease_expires_at && Date.parse(ka.lease_expires_at) > Date.now());
    const kaLine = ka && ka.mode !== 'off'
      ? (ka.mode === 'always' ? 'Always' : 'Windows') + (leaseLive ? ' · until ' + shortTime(ka.lease_expires_at) : ' · waiting')
      : 'Off';
    const lines = [
      '<b>State</b>: ' + stateLabels[machine.state] + (machine.state === 'running' ? (machine.runtime.ready ? ' (Ready)' : ' (Starting)') : ''),
      '<b>Specs</b>: ' + machine.spec.vcpus + ' vCPU · ' + machine.spec.memMiB / 1024 + ' GB',
      ...(left !== null ? ['<b>Run left</b>: ' + left + 'm / ' + machine.maxRunMinutes + 'm'] : machine.maxRunMinutes !== null && machine.maxRunMinutes > 0 ? ['<b>Run cap</b>: ' + machine.maxRunMinutes + 'm'] : []),
      ...(cooldown ? ['<b>Cooldown</b>: until ' + cooldown] : []),
      '<b>Keepalive</b>: ' + kaLine,
    ];
    return {
      html: true,
      text: stateIcon(machine.state) + ' <b>' + safeLabel(machine.name) + '</b> · <i>' + safeLabel(account.label) + '</i>\n\n<blockquote>' + lines.join('\n') + '</blockquote>\n<code>' + html(machine.id) + '</code>',
      buttons,
    };
  }
  if (name === '/metrics') {
    const [metricsRes, procRes] = await Promise.all([
      fetchMachineMetrics(remote, machine.id, '15m').catch(error => ({ error })),
      machine.state === 'running'
        ? fetchMachineProcesses(remote, machine.id, false).catch(() => null)
        : Promise.resolve(null),
    ]);
    if ('error' in metricsRes) {
      const msg = metricsRes.error instanceof PanelError ? html(metricsRes.error.message) : 'Could not load metrics.';
      return { html: true, text: '<b>Metrics · ' + safeLabel(machine.name) + '</b>\n\n' + msg, buttons: [[button('‹ Back', '/status ' + account.id + ' ' + machine.id)]] };
    }
    const latest = metricsRes.metrics.length ? metricsRes.metrics[metricsRes.metrics.length - 1] : null;
    const dataFs = metricsRes.disk?.filesystems.find(fs => fs.mount === '/data') || metricsRes.disk?.filesystems[0];
    const lines: string[] = [];
    if (latest) {
      const memPct = latest.memTotal > 0 ? Math.round((latest.memUsed / latest.memTotal) * 100) : 0;
      lines.push('<b>CPU</b>: ' + latest.cpuUsedPct.toFixed(1) + '% (' + (latest.cpuCount || machine.spec.vcpus) + ' vCPU)');
      lines.push('<b>Memory</b>: ' + formatBytes(latest.memUsed) + ' / ' + formatBytes(latest.memTotal) + ' (' + memPct + '%)');
      if (latest.netInBytesPerSec !== undefined || latest.netOutBytesPerSec !== undefined) {
        lines.push('<b>Network</b>: ↓ ' + formatRate(latest.netInBytesPerSec || 0) + ' · ↑ ' + formatRate(latest.netOutBytesPerSec || 0));
      }
      if (latest.diskReadBytesPerSec !== undefined || latest.diskWriteBytesPerSec !== undefined) {
        lines.push('<b>Disk I/O</b>: R ' + formatRate(latest.diskReadBytesPerSec || 0) + ' · W ' + formatRate(latest.diskWriteBytesPerSec || 0));
      }
      if (dataFs) {
        lines.push('<b>Disk ' + html(dataFs.mount) + '</b>: ' + formatBytes(dataFs.usedBytes) + ' / ' + formatBytes(dataFs.sizeBytes) + ' (' + Math.round(dataFs.usedPct) + '%)');
      }
    } else {
      lines.push('<i>No recent host samples (machine is ' + stateLabels[machine.state].toLowerCase() + ').</i>');
    }
    const topProcs = procRes?.processes
      ? [...procRes.processes].sort((a, b) => b.cpuPercent - a.cpuPercent || b.memPercent - a.memPercent).slice(0, 5)
      : [];
    const procBlock = topProcs.length
      ? '\n\n<b>Top processes</b>\n<blockquote>' + topProcs.map(p =>
          '<code>' + p.pid + '</code> · ' + p.cpuPercent.toFixed(1) + '% CPU · ' + p.memPercent.toFixed(1) + '% MEM\n<i>' + html(label(p.command).slice(0, 56)) + '</i>'
        ).join('\n') + '</blockquote>'
      : '';
    return {
      html: true,
      text: stateIcon(machine.state) + ' <b>Metrics · ' + safeLabel(machine.name) + '</b>\n\n<blockquote>' + lines.join('\n') + '</blockquote>' + procBlock,
      buttons: [[button('Refresh', '/metrics ' + account.id + ' ' + machine.id), button('‹ Back', '/status ' + account.id + ' ' + machine.id)]],
    };
  }
  if (name === '/ports') {
    let raw: any;
    try { raw = await remote.request('/v1/machines/' + encodeURIComponent(machine.id) + '/ports'); }
    catch (error) {
      const msg = error instanceof PanelError ? html(error.message) : 'Could not load ports.';
      return { html: true, text: '<b>Ports · ' + safeLabel(machine.name) + '</b>\n\n' + msg, buttons: [[button('‹ Back', '/status ' + account.id + ' ' + machine.id)]] };
    }
    const list = (Array.isArray(raw?.ports) ? raw.ports : []).slice().sort((a: any, b: any) => Number(a.port) - Number(b.port));
    const portRows: Button[][] = [];
    const lines = list.map((p: any) => {
      const url = raw?.enabled ? publicPortUrl(String(p.url || '')) : '';
      const portName = p.name ? safeLabel(String(p.name)) : 'Port ' + p.port;
      if (url && portRows.length < 6) portRows.push([linkButton('↗ ' + p.port + ' · ' + label(String(p.name || 'Open')), url)]);
      return '<b>' + html(String(p.port)) + '</b> · ' + portName + (url ? '\n<code>' + html(url) + '</code>' : '');
    });
    const text = '<b>Ports · ' + safeLabel(machine.name) + '</b>\n<i>' + list.length + ' of ' + maxPublicPorts + ' public</i>\n\n' +
      (lines.length ? '<blockquote>' + lines.join('\n\n') + '</blockquote>' : '<i>No public ports.</i>');
    return { html: true, text, buttons: [...portRows, [button('Refresh', '/ports ' + account.id + ' ' + machine.id), button('‹ Back', '/status ' + account.id + ' ' + machine.id)]] };
  }
  if (name === '/confirm-suspend') {
    const kaActive = Boolean(ka && ka.mode !== 'off');
    return {
      html: true,
      text: '<b>Suspend ' + safeLabel(machine.name) + '?</b>\n\nServices pause while your workspace stays intact.' + (kaActive ? '\n<i>Keepalive is on — it may wake again inside its window.</i>' : ''),
      buttons: [[button('Confirm suspend', '/suspend ' + account.id + ' ' + machine.id), button('Cancel', '/status ' + account.id + ' ' + machine.id)]],
    };
  }
  if (name === '/wake') {
    const settings = await keepaliveSettings(env.DB);
    try { await remote.wake(machine.id); }
    catch { await remote.change(machine.id, machine.state === 'stopped' ? 'start' : 'resume', 'panel-wake-' + requestId); }
    let note = 'Awake requested.';
    try {
      const lease = await remote.renewLease(machine.id, settings.leaseName, settings.leaseTtlSeconds);
      note = '✅ <b>' + safeLabel(machine.name) + '</b> awake · lease renewed' + (lease.expiresAt ? ' until ' + shortTime(lease.expiresAt) : '') + '.';
    } catch { note = '⏳ <b>' + safeLabel(machine.name) + '</b> waking · lease will renew on the next check.'; }
    return { html: true, text: note, buttons };
  }
  if (name === '/keepalive' || name === '/keepalive-set') {
    const [settings, activeCountRow] = await Promise.all([
      keepaliveSettings(env.DB),
      env.DB.prepare("SELECT COUNT(*) AS count FROM insb_keepalive WHERE mode<>'off'").first<{ count: number }>(),
    ]);
    if (name === '/keepalive-set') {
      if (!['always', 'off'].includes(args[2])) return { text: 'Usage: /keepalive-set <account> <machine> <always|off>', buttons };
      await saveKeepalive(env, account, machine.id, { mode: args[2], timezone: 'UTC', windows: [] }, dataKey, fetcher);
      return {
        html: true,
        text: args[2] === 'off'
          ? '<b>Keepalive off · ' + safeLabel(machine.name) + '</b>\nLease released; idle pause restored.'
          : '💓 <b>Keepalive on · ' + safeLabel(machine.name) + '</b>\nLease renews automatically around the clock.',
        buttons,
      };
    }
    const on = Boolean(ka && ka.mode !== 'off');
    const leaseLive = Boolean(ka?.lease_expires_at && Date.parse(ka.lease_expires_at) > Date.now());
    const lease = leaseLive ? 'Active until ' + shortTime(ka!.lease_expires_at) : ka?.lease_expires_at ? 'Expired' : 'Inactive';
    const slots = (activeCountRow?.count ?? 0) + '/' + settings.maxMachines;
    const lines = [
      '<b>Mode</b>: ' + (on ? (ka!.mode === 'always' ? 'Always' : 'Windows') : 'Off') + ' (' + slots + ' slots)',
      '<b>Lease</b>: ' + lease + ' (' + settings.leaseTtlSeconds + 's)',
      '<b>Run cap</b>: ' + (machine.maxRunMinutes !== null && machine.maxRunMinutes > 0 ? machine.maxRunMinutes + 'm' : 'Unlimited') + (ka?.run_left_minutes !== null && ka?.run_left_minutes !== undefined ? ' · ' + ka.run_left_minutes + 'm left' : ''),
      '<b>Rotation</b>: ' + (settings.rotate ? 'On (' + settings.rotateMarginMinutes + 'm before cap)' : 'Off'),
      ...(ka?.last_error ? ['<b>Error</b>: ' + html(label(ka.last_error))] : ka?.last_result ? ['<b>Last</b>: ' + html(label(ka.last_result))] : []),
    ];
    return {
      html: true,
      text: '<b>Keepalive · ' + safeLabel(machine.name) + '</b>\n\n<blockquote>' + lines.join('\n') + '</blockquote>',
      buttons: [
        on ? [button('Turn off', '/keepalive-set ' + account.id + ' ' + machine.id + ' off'), button('Drop lease', '/release ' + account.id + ' ' + machine.id)]
          : [button('Turn on (always)', '/keepalive-set ' + account.id + ' ' + machine.id + ' always'), button('Wake & renew', '/wake ' + account.id + ' ' + machine.id)],
        [button('Refresh', '/keepalive ' + account.id + ' ' + machine.id), button('‹ Back', '/status ' + account.id + ' ' + machine.id)],
      ],
    };
  }
  if (name === '/release' || name === '/confirm-release') {
    if (name === '/release' && args[2] !== 'yes') {
      return {
        html: true,
        text: '<b>Drop lease for ' + safeLabel(machine.name) + '?</b>\n\n' + (ka && ka.mode !== 'off' ? 'Keepalive is still on and will renew it on the next minute. Turn keepalive off to allow idle pause.' : 'The machine will idle-pause after 30 minutes of inactivity.'),
        buttons: [[button('Drop lease', '/confirm-release ' + account.id + ' ' + machine.id + ' yes'), button('Cancel', '/status ' + account.id + ' ' + machine.id)]],
      };
    }
    try { ka ? await releaseKeepalive(env, account, machine.id, dataKey, fetcher) : await remote.releaseLease(machine.id, (await keepaliveSettings(env.DB)).leaseName); }
    catch (error) { return { text: 'Could not drop the lease: ' + (error instanceof Error ? error.message : 'try again later.'), buttons }; }
    return { html: true, text: '<b>Lease dropped · ' + safeLabel(machine.name) + '</b>' + (ka && ka.mode !== 'off' ? '\n<i>Keepalive is still on and will renew on the next check.</i>' : ''), buttons };
  }
  const actionType: ActionType = name === '/resume' ? 'resume' : name === '/start-machine' ? 'start' : 'suspend';
  return { html: true, text: await submitAction(env, account, remote, machine, actionType, requestId), buttons };
}
function setState(state: string) {
  return ({ submitting: 'Submitting', queued: 'Queued', running: 'Running', succeeded: 'Complete', failed: 'Failed', unknown: 'Unconfirmed' } as Record<string, string>)[state] || state;
}
export async function telegramWebhook(env: AutomationEnv, request: Request, fetcher?: Fetcher): Promise<Response> {
  const header = request.headers.get('X-Telegram-Bot-Api-Secret-Token') || '';
  if (!/^[a-zA-Z0-9_-]{43}$/.test(header)) return new Response('Forbidden', { status: 403 });
  const db = database(env);
  let bot: BotRow | null;
  try { bot = await botRow(db); }
  catch (error) {
    if (!isMissingPanelTable(error)) throw error;
    await ensureDatabase(db);
    bot = await botRow(db);
  }
  if (!bot || await digest(header) !== bot.webhook_hash) return new Response('Forbidden', { status: 403 });
  const update = await request.json().catch(() => null) as TelegramUpdate | null;
  const callback = update?.callback_query, message = callback ? callback.message : update?.message;
  const sender = callback ? callback.from : message?.from;
  if (!update || !Number.isSafeInteger(update.update_id) || update.update_id < 0 || !message ||
      message.chat?.type !== 'private' || String(message.chat.id) !== bot.chat_id || String(sender?.id) !== bot.chat_id || sender?.is_bot ||
      (callback ? typeof callback.id !== 'string' || callback.id.length > 200 || !Number.isSafeInteger(message.message_id) || message.message_id! <= 0
        : typeof message.text !== 'string' || !message.text.startsWith('/') || message.text.length > 1000))
    return Response.json({ ok: true });
  const timestamp = Date.now();
  const validToken = callback && typeof callback.data === 'string' && /^ib:[a-f0-9]{32}$/.test(callback.data) ? callback.data.slice(3) : null;
  const [telegram, selectedButton, existingEntry] = await Promise.all([
    botClient(env, bot, fetcher),
    validToken
      ? db.prepare('SELECT command,request_id FROM insb_telegram_buttons WHERE token=? AND webhook_hash=? AND expires_at>?')
        .bind(validToken, bot.webhook_hash, timestamp).first<ButtonRow>()
      : Promise.resolve(null),
    db.prepare('SELECT request_id,status FROM insb_telegram_updates WHERE update_id=?').bind(update.update_id).first<{ request_id: string; status: string }>(),
  ]);
  if (callback && !selectedButton) {
    try { await telegram.request('answerCallbackQuery', { callback_query_id: callback.id, text: 'This button expired. Send /accounts to reopen the list.', show_alert: true }); }
    catch { /* Ignore expired callback acknowledgement errors. */ }
    return Response.json({ ok: true });
  }
  // Answer valid callbacks in parallel with command execution to eliminate an extra round-trip before work starts.
  const ack = callback
    ? telegram.request('answerCallbackQuery', { callback_query_id: callback.id }).catch(() => {})
    : Promise.resolve();
  let entry = existingEntry;
  if (!entry) {
    if (!callback && typeof message.date === 'number' && Math.abs(timestamp - message.date * 1000) > 300000) return Response.json({ ok: true });
    const reqId = selectedButton?.request_id || crypto.randomUUID();
    const [, claim, persisted] = await db.batch([
      db.prepare('INSERT OR IGNORE INTO insb_telegram_updates (update_id,request_id,expires_at) VALUES (?,?,?)')
        .bind(update.update_id, reqId, timestamp + 7 * 86400000),
      db.prepare("UPDATE insb_telegram_updates SET status='processing',lease_until=? WHERE update_id=? AND status<>'done' AND lease_until<=?")
        .bind(timestamp + 60000, update.update_id, timestamp),
      db.prepare('SELECT request_id,status FROM insb_telegram_updates WHERE update_id=?').bind(update.update_id),
    ]);
    const row = (persisted.results as { request_id: string; status: string }[])[0];
    if (!row || !claim.meta.changes) { await ack; return new Response('Retry later', { status: 503 }); }
    entry = row;
  } else {
    if (entry.status === 'done') { await ack; return Response.json({ ok: true }); }
    const claim = await db.prepare("UPDATE insb_telegram_updates SET status='processing',lease_until=? WHERE update_id=? AND status<>'done' AND lease_until<=?")
      .bind(timestamp + 60000, update.update_id, timestamp).run();
    if (!claim.meta.changes) { await ack; return new Response('Retry later', { status: 503 }); }
  }
  try {
    let reply: Reply;
    try { reply = await command(env, bot, selectedButton?.command || message.text!, entry.request_id, fetcher); }
    catch (error) { reply = { text: error instanceof PanelError ? error.message : 'The request could not be completed. Try again shortly.', buttons: homeButtons() }; }
    const current = await botRow(db);
    if (current?.webhook_hash !== bot.webhook_hash) { await ack; return Response.json({ ok: true }); }
    await Promise.all([ack, telegram.reply(db, bot, reply, callback ? message.message_id : undefined)]);
    await db.batch([db.prepare("UPDATE insb_telegram_updates SET status='done',lease_until=0 WHERE update_id=?").bind(update.update_id),
      db.prepare('DELETE FROM insb_telegram_updates WHERE expires_at<?').bind(timestamp)]);
    return Response.json({ ok: true });
  } catch {
    await ack;
    await db.prepare("UPDATE insb_telegram_updates SET status='pending',lease_until=0 WHERE update_id=?").bind(update.update_id).run();
    return new Response('Retry later', { status: 503 });
  }
}
export async function checkTelegramNotifications(env: AutomationEnv, dataKey: string, fetcher?: Fetcher, tick = 0) {
  const db = env.DB, bot = await botRow(db);
  if (!bot?.notify_offline) return;
  let telegram: Telegram;
  try { telegram = await botClient(env, bot, fetcher); }
  catch {
    await db.prepare('UPDATE insb_telegram SET last_error=? WHERE id=1 AND webhook_hash=?')
      .bind('Could not decrypt the bot credentials. Re-enter the original token in the panel, or disconnect and reconnect. Keepalive is unaffected.', bot.webhook_hash).run();
    return;
  }
  const accounts = await db.prepare('SELECT * FROM insb_accounts WHERE enabled=1 AND deleted_at IS NULL ORDER BY id').all<AccountRow>();
  const offset = tick % Math.max(accounts.results.length, 1);
  const ordered = [...accounts.results.slice(offset), ...accounts.results.slice(0, offset)];
  const activeAccounts = new Set(accounts.results.map(account => account.id));
  const seen = new Set<string>();
  const missing: { account: AccountRow; machineId: string }[] = [];
  let failure = '';
  const observe = async (account: AccountRow, machine: { id: string; name: string; state: string }) => {
    const previous = await db.prepare('SELECT * FROM insb_machine_watch WHERE machine_id=?').bind(machine.id).first<WatchRow>();
    if (!previous) {
      await db.prepare('INSERT OR IGNORE INTO insb_machine_watch (machine_id,account_id,state) VALUES (?,?,?)').bind(machine.id, account.id, machine.state).run();
      return;
    }
    if (!activeAccounts.has(previous.account_id))
      await db.prepare('UPDATE insb_machine_watch SET account_id=? WHERE machine_id=?').bind(account.id, machine.id).run();
    let pendingText = previous.pending_text;
    if (['suspended', 'stopped', 'error', 'deleted'].includes(machine.state) && previous.state === 'running' && !pendingText) {
      pendingText = '🔔 Machine offline\n' + label(account.label) + ' / ' + label(machine.name) + '\nState: ' + (stateLabels[machine.state as keyof typeof stateLabels] || machine.state);
      await db.prepare('UPDATE insb_machine_watch SET state=?,pending_text=? WHERE machine_id=?').bind(machine.state, pendingText, machine.id).run();
    }
    if (pendingText) {
      const current = await botRow(db);
      if (!current?.notify_offline || current.webhook_hash !== bot.webhook_hash) return;
      const [heading, ...lines] = pendingText.replace(/\n\/status [^\n]+$/, '').split('\n');
      const alertButtons = machineButtons(account.id, machine.id, machine.state);
      await telegram.reply(db, bot, {
        html: true,
        text: '🔴 <b>' + html(heading.replace(/^🔔\s*/, '')) + '</b>\n\n<blockquote>' + html(lines.join('\n')) + '</blockquote>' + (machine.state === 'running' ? '\n\n🟢 It is running again.' : ''),
        buttons: alertButtons,
      });
      await db.prepare('UPDATE insb_machine_watch SET pending_text=NULL WHERE machine_id=?').bind(machine.id).run();
    }
    if (machine.state === 'running' && previous.state !== 'running')
      await db.prepare("UPDATE insb_machine_watch SET state='running' WHERE machine_id=?").bind(machine.id).run();
  };
  for (const account of ordered) {
    try {
      const remote = new Instabox(await decryptKey(account.key_ciphertext, account.key_iv, dataKey, account.id), fetcher);
      const machines = await remote.list();
      const watched = await db.prepare('SELECT * FROM insb_machine_watch WHERE account_id=?').bind(account.id).all<WatchRow>();
      const present = new Set(machines.map(machine => machine.id));
      for (const previous of watched.results) if (!present.has(previous.machine_id)) missing.push({ account, machineId: previous.machine_id });
      for (const machine of machines) {
        if (seen.has(machine.id)) continue;
        seen.add(machine.id);
        await observe(account, machine);
      }
    } catch (error) {
      failure = error instanceof PanelError ? error.message : 'The offline check did not finish; it will retry on the next tick.';
      if (error instanceof PanelError && error.code === 'automation_budget') break;
    }
  }
  if (!failure) {
    try {
      for (const candidate of missing) {
        if (seen.has(candidate.machineId)) continue;
        seen.add(candidate.machineId);
        await observe(candidate.account, { id: candidate.machineId, name: candidate.machineId, state: 'deleted' });
      }
    } catch (error) { failure = error instanceof PanelError ? error.message : 'Offline alerts did not finish sending; they will retry on the next tick.'; }
  }
  await db.prepare('UPDATE insb_telegram SET last_error=? WHERE id=1 AND webhook_hash=? AND last_error<>?').bind(failure, bot.webhook_hash, failure).run();
}
