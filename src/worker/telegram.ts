import type { TelegramStatus } from '../shared/telegram';
import { actionLabels, actionSourceLabels, stateLabels, type Machine, type ActionType } from '../shared/types';
import { automationDataKey, decryptAutomation, encryptAutomation, enableAutomation, isDatabaseCredential, migrateAutomation, type AutomationEnv } from './automation';
import { decryptKey } from './crypto';
import { digest, encode } from './password';
import { database, ensureDatabase } from './schema';
import { PanelError } from './errors';
import { type AccountRow, type ActionRow } from './db';
import { Instabox, type Fetcher } from './instabox';
import { applyOperation, createAction } from './actions';
import { keepaliveSettings, releaseKeepalive, saveKeepalive } from './keepalive';
import { runLeftMinutes } from '../shared/keepalive';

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
const homeButtons = () => [[button('🗂 Accounts', '/accounts'), button('🔔 Alerts', '/notifications')], [button('📋 Recent activity', '/activity')]];
const machineButtons = (accountId: string, machineId: string, machineName: string): Button[][] => [
  [copyButton('📋 Copy machine ID', machineId)],
  [button('🔄 Refresh', '/status ' + accountId + ' ' + machineId), button('💓 Keepalive', '/keepalive ' + accountId + ' ' + machineId)],
  [button('‹ Machines', '/machines ' + accountId), button('🗂 Accounts', '/accounts')],
];
const utc = (value: string) => new Date(value).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
const clock = (value: number | null) => value ? new Date(value).toISOString().replace('T', ' ').slice(0, 16) + ' UTC' : '—';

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
  { command: 'start', description: 'Open the machine control panel' },
  { command: 'accounts', description: 'List connected accounts' },
  { command: 'machines', description: 'List machines for an account' },
  { command: 'status', description: 'Show a machine and act on it' },
  { command: 'resume', description: 'Resume a suspended machine' },
  { command: 'suspend', description: 'Suspend a running machine' },
  { command: 'wake', description: 'Wake a paused machine and renew its lease' },
  { command: 'keepalive', description: 'Keepalive status and controls' },
  { command: 'release', description: 'Drop the activity lease' },
  { command: 'activity', description: 'Recent operations' },
  { command: 'notifications', description: 'Offline alert settings' },
  { command: 'help', description: 'How to use this bot' },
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
  await telegram.request('setWebhook', { url: origin + '/api/telegram/webhook', secret_token: webhookSecret, allowed_updates: ['message', 'callback_query'], max_connections: 1 });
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
    if (machine.state !== (type === 'resume' ? 'suspended' : 'running') || machine.operationId)
      return 'The machine is ' + stateLabels[machine.state].toLowerCase() + ', so that command does not apply. Start a stopped machine from the panel.';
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
  const description = action.state === 'succeeded' ? 'done' : action.state === 'failed' ? 'failed: ' + action.error_message : action.state === 'unknown' ? 'unconfirmed; retry the original request from the panel activity log' : 'accepted and running';
  const keepalive = type === 'suspend' && await env.DB.prepare("SELECT machine_id FROM insb_keepalive WHERE machine_id=? AND mode<>'off'").bind(machine.id).first();
  return (type === 'resume' ? 'Resume' : 'Suspend') + ' ' + label(machine.name) + ': ' + description + (keepalive ? '\nKeepalive is on for this machine; it may wake again inside the window.' : '');
}
const help = '<b>InstaBox Panel</b>\nYour private machine console.\n\nTap a button to pick an account and a machine, then check state, resume or suspend it.\n\n<b>Commands</b>\n/accounts — connected accounts\n/machines &lt;account&gt; — its machines\n/status &lt;account&gt; &lt;machine&gt; — details\n/resume, /suspend — control a machine\n/wake — wake a paused machine\n/keepalive — lease and rotation\n/release — drop the lease\n/activity — recent operations\n/notifications — offline alerts\n/help — this message';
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
    const buttons = [[button('‹ Accounts', '/accounts'), button('🔄 Refresh', '/activity')]];
    return { html: true, text: '<b>📋 Recent activity</b>\n\n' + (rows.results.length ? rows.results.map(row => {
      const icon = row.state === 'succeeded' ? '✅' : row.state === 'failed' ? '❌' : row.state === 'unknown' ? '⚠️' : '⏳';
      return icon + ' <b>' + safeLabel(row.machine_name) + '</b> · ' + actionLabels[row.type as ActionType] +
        '\n    ' + (setState(row.state)) + ' · ' + actionSourceLabels[(row.source || 'unknown') as keyof typeof actionSourceLabels] +
        (row.error_message ? '\n    <i>' + html(label(row.error_message)) + '</i>' : '');
    }).join('\n\n') : 'No activity yet.') , buttons };
  }
  if (name === '/accounts') {
    const page = Number(args[0] || '1');
    if (!Number.isSafeInteger(page) || page < 1 || page > 100000) return { text: 'Page must be an integer from 1 to 100000.', buttons: homeButtons() };
    const accounts = await env.DB.prepare('SELECT * FROM insb_accounts WHERE deleted_at IS NULL ORDER BY created_at,id LIMIT 11 OFFSET ?').bind((page - 1) * 10).all<AccountRow>();
    const selected = accounts.results.slice(0, 10);
    const buttons = selected.filter(account => account.enabled).map(account => [button('🗂 ' + label(account.label), '/machines ' + account.id)]);
    const pages = [...(page > 1 ? [button('‹ Previous', '/accounts ' + (page - 1))] : []), ...(accounts.results.length > 10 ? [button('Next ›', '/accounts ' + (page + 1))] : [])];
    if (pages.length) buttons.push(pages);
    buttons.push([button('🔔 Alerts', '/notifications'), button('Help', '/help')]);
    return { html: true, text: '<b>🗂 Connected accounts</b> · page ' + page + '\n\n' + (selected.length
      ? selected.map(account => (account.enabled ? '🟢 ' : '⚪ ') + '<b>' + safeLabel(account.label) + '</b> · ' + (account.enabled ? 'enabled' : 'disabled')).join('\n') + '\n\nPick an account to see its machines.'
      : 'No accounts connected. Add one in the panel first.'), buttons };
  }
  if (name === '/notifications') {
    if (!args[0]) return { html: true, text: '<b>🔔 Offline alerts</b>\n\nCurrently: ' + (bot.notify_offline ? 'on' : 'off') + '\nYou are alerted when a machine goes from running to suspended, stopped or error. The first check only sets the baseline.', buttons: [[button(bot.notify_offline ? 'Turn alerts off' : 'Turn alerts on', '/notifications ' + (bot.notify_offline ? 'off' : 'on'))], [button('‹ Accounts', '/accounts')]] };
    if (!['on', 'off'].includes(args[0])) return { text: 'Usage: /notifications on or /notifications off', buttons: homeButtons() };
    const enabled = Number(args[0] === 'on');
    await env.DB.batch([
      env.DB.prepare('DELETE FROM insb_machine_watch WHERE EXISTS(SELECT id FROM insb_telegram WHERE id=1 AND webhook_hash=? AND notify_offline<>?)').bind(bot.webhook_hash, enabled),
      env.DB.prepare('UPDATE insb_telegram SET notify_offline=? WHERE id=1 AND webhook_hash=? AND notify_offline<>?').bind(enabled, bot.webhook_hash, enabled),
    ]);
    return { text: args[0] === 'on' ? '🔔 Offline alerts are on. The first check sets the baseline; after that you are alerted when a running machine goes offline, once per event.' : '🔕 Offline alerts are off.', buttons: homeButtons() };
  }
  if (!['/machines', '/status', '/resume', '/suspend', '/confirm-suspend', '/wake', '/keepalive', '/keepalive-set', '/release', '/confirm-release'].includes(name))
    return { text: help, html: true, buttons: homeButtons() };
  if (!args[0]) return command(env, bot, '/accounts', requestId, fetcher);
  if (name !== '/machines' && !args[1]) return command(env, bot, '/machines ' + args[0], requestId, fetcher);
  const account = await findAccount(env.DB, args[0]);
  const dataKey = await automationDataKey(env);
  const remote = new Instabox(await decryptKey(account.key_ciphertext, account.key_iv, dataKey, account.id), fetcher);
  if (name === '/machines') {
    const page = Number(args[1] || '1');
    if (!Number.isSafeInteger(page) || page < 1 || page > 100000) return { text: 'Page must be an integer from 1 to 100000.', buttons: homeButtons() };
    const machines = (await remote.list()).filter(machine => machine.state !== 'deleted'), selected = machines.slice((page - 1) * 8, page * 8);
    const buttons = selected.map(machine => [button(stateIcon(machine.state) + ' ' + label(machine.name), '/status ' + account.id + ' ' + machine.id)]);
    const pages = [...(page > 1 ? [button('‹ Previous', '/machines ' + account.id + ' ' + (page - 1))] : []), ...(machines.length > page * 8 ? [button('Next ›', '/machines ' + account.id + ' ' + (page + 1))] : [])];
    if (pages.length) buttons.push(pages);
    buttons.push([button('‹ Accounts', '/accounts'), button('🔄 Refresh', '/machines ' + account.id + ' ' + page)]);
    return { html: true, text: '<b>🖥 ' + safeLabel(account.label) + '</b>\n' + machines.length + ' machines · page ' + page + '\n\n' + (selected.length
      ? selected.map(machine => stateIcon(machine.state) + ' <b>' + safeLabel(machine.name) + '</b>\n    ' + stateLabels[machine.state] + ' · ' + machine.spec.vcpus + ' vCPU / ' + machine.spec.memMiB / 1024 + ' GB').join('\n\n') + '\n\nTap a machine to see its details.'
      : 'No more machines.'), buttons };
  }
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(args[1])) return { text: 'That machine ID is not valid.', buttons: homeButtons() };
  const pending = await env.DB.prepare("SELECT * FROM insb_actions WHERE account_id=? AND machine_id=? AND state IN ('submitting','queued','running','unknown') ORDER BY created_at DESC LIMIT 1").bind(account.id, args[1]).first<ActionRow>();
  if (pending?.operation_id) await applyOperation(env.DB, pending, await remote.operation(pending.operation_id, 0));
  const machine = await remote.machine(args[1]);
  const buttons = machineButtons(account.id, machine.id, machine.name);
  if (name === '/status') {
    if (!machine.operationId && machine.state === 'suspended') buttons[0].unshift(button('▶ Resume', '/resume ' + account.id + ' ' + machine.id));
    if (!machine.operationId && machine.state === 'running') buttons[0].unshift(button('⏸ Suspend', '/confirm-suspend ' + account.id + ' ' + machine.id));
    const ka = await keepaliveRow(env.DB, machine.id);
    const left = machine.state === 'running' ? runLeftMinutes(machine) : null;
    const lease = ka?.lease_expires_at && Date.parse(ka.lease_expires_at) > Date.now() ? 'until ' + utc(ka.lease_expires_at) : 'not active';
    return { html: true, text: '<b>' + stateIcon(machine.state) + ' ' + safeLabel(machine.name) + '</b>\n' + safeLabel(account.label) + '\n\n<b>State</b>  ' + stateLabels[machine.state] +
      '\n<b>Service</b>  ' + (machine.runtime.ready ? 'ready' : 'not ready') + '\n<b>Size</b>  ' + machine.spec.vcpus + ' vCPU / ' + machine.spec.memMiB / 1024 + ' GB' +
      (left !== null ? '\n<b>Run left</b>  ' + left + ' minutes of ' + machine.maxRunMinutes : machine.maxRunMinutes !== null && machine.maxRunMinutes > 0 ? '\n<b>Run cap</b>  ' + machine.maxRunMinutes + ' minutes' : '') +
      '\n<b>Lease</b>  ' + lease + (ka && ka.mode !== 'off' ? ' · keepalive ' + ka.mode : ' · keepalive off') +
      '\n<b>Machine ID</b>\n<code>' + html(machine.id) + '</code>\n\n' + (machine.state === 'stopped' ? 'Start it from the panel first.' : 'Use the buttons below to act or refresh.'), buttons };
  }
  if (name === '/confirm-suspend') return { html: true, text: '<b>⏸ Suspend ' + safeLabel(machine.name) + '?</b>\n\nServices stop while suspended, but the workspace is preserved. If keepalive is on, it may wake again inside the window.', buttons: [[button('Confirm suspend', '/suspend ' + account.id + ' ' + machine.id), button('Cancel', '/status ' + account.id + ' ' + machine.id)]] };
  if (name === '/wake') {
    try { await remote.wake(machine.id); }
    catch { await remote.change(machine.id, machine.state === 'stopped' ? 'start' : 'resume', 'panel-wake-' + requestId); }
    let note = 'Wake requested.';
    try { const lease = await remote.renewLease(machine.id, (await keepaliveSettings(env.DB)).leaseName, (await keepaliveSettings(env.DB)).leaseTtlSeconds); note = 'Awake and lease renewed' + (lease.expiresAt ? ' until ' + utc(lease.expiresAt) : '') + '.'; }
    catch { note += ' The lease will renew on the next keepalive check.'; }
    return { text: note, buttons: machineButtons(account.id, machine.id, machine.name) };
  }
  if (name === '/keepalive' || name === '/keepalive-set') {
    const settings = await keepaliveSettings(env.DB);
    if (name === '/keepalive-set') {
      if (!['always', 'off'].includes(args[2])) return { text: 'Usage: /keepalive-set <account> <machine> <always|off>', buttons: machineButtons(account.id, machine.id, machine.name) };
      const overview = await saveKeepalive(env, account, machine.id, { mode: args[2], timezone: 'UTC', windows: [] }, dataKey, fetcher);
      const policy = overview.policies.find(item => item.machineId === machine.id);
      return { text: args[2] === 'off' ? 'Keepalive turned off for ' + label(machine.name) + '. The lease is released, so it idle-pauses again after 30 minutes.' : 'Keepalive is on around the clock for ' + label(machine.name) + '.', buttons: policy ? machineButtons(account.id, machine.id, machine.name) : homeButtons() };
    }
    const ka = await keepaliveRow(env.DB, machine.id);
    const on = ka && ka.mode !== 'off';
    const lease = ka?.lease_expires_at ? (Date.parse(ka.lease_expires_at) > Date.now() ? 'until ' + utc(ka.lease_expires_at) : 'expired') : 'not active';
    return { html: true, text: '<b>💓 Keepalive · ' + safeLabel(machine.name) + '</b>\n\n<b>Mode</b>  ' + (on ? ka!.mode : 'off') +
      '\n<b>Lease</b>  ' + lease + '\n<b>Run cap</b>  ' + (machine.maxRunMinutes !== null && machine.maxRunMinutes > 0 ? machine.maxRunMinutes + ' minutes' : 'unlimited') +
      '\n<b>Rotation</b>  ' + (settings.rotate ? 'on, ' + settings.rotateMarginMinutes + ' min before the cap' : 'off') + '\n<b>Lease length</b>  ' + settings.leaseTtlSeconds + 's' +
      (ka?.run_left_minutes !== null && ka?.run_left_minutes !== undefined ? '\n<b>Run left</b>  ' + ka.run_left_minutes + ' minutes' : '') +
      '\n\n' + (ka?.last_error ? '⚠️ ' + html(label(ka.last_error)) : ka?.last_result ? html(label(ka.last_result)) : 'Waiting for the next check.') +
      '\n\nA lease prevents the 30-minute idle pause. Rotation resets the free-plan run timer before the cap, so no cooldown starts.', buttons: [
      [on ? button('Turn keepalive off', '/keepalive-set ' + account.id + ' ' + machine.id + ' off') : button('Keepalive always on', '/keepalive-set ' + account.id + ' ' + machine.id + ' always')],
      [button('Drop lease', '/release ' + account.id + ' ' + machine.id), button('‹ Back', '/status ' + account.id + ' ' + machine.id)],
    ] };
  }
  if (name === '/release' || name === '/confirm-release') {
    if (name === '/release' && args[2] !== 'yes') return { html: true, text: '<b>Drop the lease for ' + safeLabel(machine.name) + '?</b>\n\nIf keepalive stays on, the next check takes the lease again within a minute. If you want the machine to idle-pause, turn keepalive off.', buttons: [[button('Drop lease', '/confirm-release ' + account.id + ' ' + machine.id + ' yes'), button('Cancel', '/status ' + account.id + ' ' + machine.id)]] };
    const ka = await keepaliveRow(env.DB, machine.id);
    try { ka ? await releaseKeepalive(env, account, machine.id, dataKey, fetcher) : await remote.releaseLease(machine.id, (await keepaliveSettings(env.DB)).leaseName); }
    catch (error) { return { text: 'Could not drop the lease: ' + (error instanceof Error ? error.message : 'try again later.'), buttons: machineButtons(account.id, machine.id, machine.name) }; }
    return { text: 'Lease dropped for ' + label(machine.name) + '.' + (ka && ka.mode !== 'off' ? ' Keepalive is still on, so it will be renewed on the next check.' : ''), buttons: machineButtons(account.id, machine.id, machine.name) };
  }
  return { text: await submitAction(env, account, remote, machine, name === '/resume' ? 'resume' : 'suspend', requestId), buttons };
}
function setState(state: string) {
  return ({ submitting: 'Submitting', queued: 'Queued', running: 'Running', succeeded: 'Complete', failed: 'Failed', unknown: 'Unconfirmed' } as Record<string, string>)[state] || state;
}
export async function telegramWebhook(env: AutomationEnv, request: Request, fetcher?: Fetcher): Promise<Response> {
  const header = request.headers.get('X-Telegram-Bot-Api-Secret-Token') || '';
  if (!/^[a-zA-Z0-9_-]{43}$/.test(header)) return new Response('Forbidden', { status: 403 });
  const db = database(env), bot = await botRow(db);
  if (!bot || await digest(header) !== bot.webhook_hash) return new Response('Forbidden', { status: 403 });
  const update = await request.json().catch(() => null) as TelegramUpdate | null;
  const callback = update?.callback_query, message = callback ? callback.message : update?.message;
  const sender = callback ? callback.from : message?.from;
  if (!update || !Number.isSafeInteger(update.update_id) || update.update_id < 0 || !message ||
      message.chat?.type !== 'private' || String(message.chat.id) !== bot.chat_id || String(sender?.id) !== bot.chat_id || sender?.is_bot ||
      (callback ? typeof callback.id !== 'string' || callback.id.length > 200 || !Number.isSafeInteger(message.message_id) || message.message_id! <= 0
        : typeof message.text !== 'string' || !message.text.startsWith('/') || message.text.length > 1000))
    return Response.json({ ok: true });
  await ensureDatabase(db);
  const telegram = await botClient(env, bot, fetcher);
  let selectedButton: ButtonRow | null = null;
  if (callback) {
    if (typeof callback.data === 'string' && /^ib:[a-f0-9]{32}$/.test(callback.data)) {
      selectedButton = await db.prepare('SELECT command,request_id FROM insb_telegram_buttons WHERE token=? AND webhook_hash=? AND expires_at>?')
        .bind(callback.data.slice(3), bot.webhook_hash, Date.now()).first<ButtonRow>();
    }
    try { await telegram.request('answerCallbackQuery', { callback_query_id: callback.id, ...(selectedButton ? {} : { text: 'This button expired. Send /accounts to reopen the list.', show_alert: true }) }); }
    catch { /* An expired callback must not block a valid action or retry. */ }
    if (!selectedButton) return Response.json({ ok: true });
  }
  const timestamp = Date.now();
  let entry = await db.prepare('SELECT request_id,status FROM insb_telegram_updates WHERE update_id=?').bind(update.update_id).first<{ request_id: string; status: string }>();
  if (!entry) {
    if (!callback && typeof message.date === 'number' && Math.abs(timestamp - message.date * 1000) > 300000) return Response.json({ ok: true });
    await db.prepare('INSERT OR IGNORE INTO insb_telegram_updates (update_id,request_id,expires_at) VALUES (?,?,?)')
      .bind(update.update_id, selectedButton?.request_id || crypto.randomUUID(), timestamp + 7 * 86400000).run();
    entry = await db.prepare('SELECT request_id,status FROM insb_telegram_updates WHERE update_id=?').bind(update.update_id).first<{ request_id: string; status: string }>();
  }
  if (!entry || entry.status === 'done') return Response.json({ ok: true });
  const claim = await db.prepare("UPDATE insb_telegram_updates SET status='processing',lease_until=? WHERE update_id=? AND status<>'done' AND lease_until<=?")
    .bind(timestamp + 60000, update.update_id, timestamp).run();
  if (!claim.meta.changes) return new Response('Retry later', { status: 503 });
  try {
    let reply: Reply;
    try { reply = await command(env, bot, selectedButton?.command || message.text!, entry.request_id, fetcher); }
    catch (error) { reply = { text: error instanceof PanelError ? error.message : 'The request could not be completed. Try again shortly.', buttons: homeButtons() }; }
    const current = await botRow(db);
    if (current?.webhook_hash !== bot.webhook_hash) return Response.json({ ok: true });
    await telegram.reply(db, bot, reply, callback ? message.message_id : undefined);
    await db.batch([db.prepare("UPDATE insb_telegram_updates SET status='done',lease_until=0 WHERE update_id=?").bind(update.update_id),
      db.prepare('DELETE FROM insb_telegram_updates WHERE expires_at<?').bind(timestamp)]);
    return Response.json({ ok: true });
  } catch {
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
      await telegram.reply(db, bot, { html: true, text: '<b>' + html(heading) + '</b>\n\n' + html(lines.join('\n')) + (machine.state === 'running' ? '\n\n🟢 It is running again.' : '\n\nUse the buttons below for the latest state.'), buttons: machineButtons(account.id, machine.id, machine.name) });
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
