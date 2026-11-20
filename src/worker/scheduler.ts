import { automationDataKey, type AutomationEnv } from './automation';
import { checkKeepalive } from './keepalive';
import { checkTelegramNotifications } from './telegram';
import { database, ensureDatabase } from './schema';
import { PanelError } from './errors';
import type { Fetcher } from './instabox';

export async function runAutomation(env: AutomationEnv, scheduledTime = Date.now(), fetcher: Fetcher = (input, init) => fetch(input, init)): Promise<void> {
  if (!env.DB) return;
  const db = database(env);
  await ensureDatabase(db);
  if (!await db.prepare('SELECT id FROM insb_automation WHERE id=1').first()) return;
  const timestamp = Date.now(), tick = Math.floor(scheduledTime / 60000), token = crypto.randomUUID();
  const claim = await db.prepare('UPDATE insb_scheduler SET lease_token=?,lease_until=?,last_tick=? WHERE id=1 AND lease_until<=? AND last_tick<?')
    .bind(token, timestamp + 180000, tick, timestamp, tick).run();
  if (!claim.meta.changes) return;
  let requests = 0;
  const limitedFetch: Fetcher = (input, init) => {
    if (requests >= 40 || Date.now() - timestamp > 120000)
      throw new PanelError(503, 'automation_budget', 'This automation run reached its request or time limit and will continue next run.', true);
    requests++;
    return fetcher(input, init);
  };
  let notificationRequests = 0;
  const notificationFetch: Fetcher = (input, init) => {
    if (notificationRequests >= 20 || Date.now() - timestamp > 60000)
      throw new PanelError(503, 'automation_budget', 'Notification checks reached their budget limit this run and will continue next run; the keepalive budget is reserved.', true);
    notificationRequests++;
    return limitedFetch(input, init);
  };
  try {
    const dataKey = await automationDataKey(env);
    try { await checkTelegramNotifications(env, dataKey, notificationFetch, tick); }
    finally { await checkKeepalive(env, dataKey, limitedFetch); }
  } finally {
    await db.prepare('UPDATE insb_scheduler SET lease_until=0,last_run_at=? WHERE id=1 AND lease_token=?').bind(Date.now(), token).run();
  }
}
