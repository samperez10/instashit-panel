import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
const openMachineAction = async (page, name, label) => {
  await page.getByRole('button', { name: 'View details for ' + name, exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: label, exact: true }).click();
};

export async function checkPortViews(page, output) {
  await openMachineAction(page, 'development', 'Ports');
  const modal = page.getByRole('dialog', { name: 'development · Port forwarding', exact: true });
  await modal.getByText('No public ports yet', { exact: true }).waitFor();
  await modal.getByRole('button', { name: 'Publish port', exact: true }).click();
  await modal.getByLabel('Port number', { exact: true }).fill('5901');
  await modal.getByRole('button', { name: 'Publish', exact: true }).click();
  await modal.getByText('5901 and 6768 are reserved platform ports and cannot be made public.', { exact: true }).waitFor();
  await modal.getByLabel('Port number', { exact: true }).fill('3000');
  await modal.getByLabel('Port name (optional)', { exact: true }).fill('dev preview');
  await modal.getByRole('button', { name: 'Publish', exact: true }).click();
  const card = modal.locator('.port-card'); await card.getByText('dev preview', { exact: true }).waitFor();
  const url = await card.locator('a').getAttribute('href');
  assert.ok(url.startsWith('https://')); assert.equal(await card.locator('a').getAttribute('rel'), 'noopener noreferrer');
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async value => { window.__copiedPort = value; } } }));
  await modal.getByRole('button', { name: 'Copy address for port 3000', exact: true }).click();
  assert.equal(await page.evaluate(() => window.__copiedPort), url);
  await modal.getByRole('button', { name: 'Rename port 3000', exact: true }).click();
  assert.equal(await modal.getByLabel('Port number', { exact: true }).isDisabled(), true);
  const name = '<img src=x onerror=alert(1)>';
  await modal.getByLabel('Port name (optional)', { exact: true }).fill(name);
  await modal.getByRole('button', { name: 'Save name', exact: true }).click();
  await card.getByText(name, { exact: true }).waitFor();
  assert.equal(await card.locator('img').count(), 0); assert.equal(await card.locator('a').getAttribute('href'), url);
  await page.screenshot({ path: path.join(output, 'ports-desktop.png') });
  const viewport = page.viewportSize(); await page.setViewportSize({ width: 390, height: 844 });
  assert.ok((await modal.boundingBox()).width <= 390);
  assert.equal(await modal.evaluate(e => e.scrollWidth <= e.clientWidth + 1), true, 'port modal fits mobile width');
  await page.screenshot({ path: path.join(output, 'ports-mobile.png') });
  await modal.getByRole('button', { name: 'Remove forwarding for port 3000', exact: true }).click();
  await modal.getByRole('button', { name: 'Keep forwarding', exact: true }).click(); assert.equal(await card.count(), 1);
  await modal.getByRole('button', { name: 'Remove forwarding for port 3000', exact: true }).click();
  await modal.getByRole('button', { name: 'Remove forwarding', exact: true }).click();
  await modal.getByText('No public ports yet', { exact: true }).waitFor();
  await modal.getByRole('button', { name: 'Close', exact: true }).click(); await page.setViewportSize(viewport);
  await page.getByRole('button', { name: 'View details for development', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Ports', exact: true }).click();
  await modal.getByText('No public ports yet', { exact: true }).waitFor();
  await modal.getByRole('button', { name: 'Close', exact: true }).click();
  await openMachineAction(page, 'browser-agent', 'Ports');
  const paused = page.getByRole('dialog', { name: 'browser-agent · Port forwarding', exact: true });
  await paused.getByText('No public ports yet', { exact: true }).waitFor();
  assert.equal(await paused.getByRole('button', { name: 'Publish port', exact: true }).isDisabled(), false);
  await paused.getByText(/The machine is not running/).waitFor(); await paused.getByRole('button', { name: 'Close', exact: true }).click();
}

export async function checkPortFailures(browser, root, output) {
  const base = 'http://127.0.0.1:4183';
  const child = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), '--mode', 'test', '--host', '127.0.0.1', '--port', '4183', '--strictPort'], { cwd: root, env: { ...process.env, VITE_DEMO: 'false' }, windowsHide: true, stdio: 'ignore' });
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  let page, readError = false, loseWrite = false, scopeError = false, enabled = true, malformedUrl = false;
  const stamp = new Date().toISOString(), effects = [], pageErrors = [], ports = { a: [], b: [] };
  try {
    let ready = false;
    for (let i = 0; i < 100; i++) { try { ready = (await fetch(base)).ok; } catch {} if (ready) break; await new Promise(r => setTimeout(r, 150)); }
    assert.ok(ready, 'port browser fixture server did not start');
    page = await context.newPage(); page.on('pageerror', e => pageErrors.push(e.message));
    await page.route('**/api/**', async route => {
      const request = route.request(), url = new URL(request.url()), method = request.method();
      const send = (json, status = 200) => route.fulfill({ status, json });
      if (url.pathname === '/api/session') return send({ authenticated: true, setupRequired: false, username: 'test-admin', demo: false });
      if (url.pathname === '/api/accounts') return send({ accounts: ['a', 'b'].map(id => ({ id, label: 'Account ' + id, enabled: true, login: id, userId: id, email: '', keySuffix: 'test', createdAt: stamp, updatedAt: stamp })) });
      if (url.pathname === '/api/actions') return send({ actions: [] });
      if (url.pathname === '/api/keepalive') return send({ intervalMinutes: 1, maxMachines: 20, settings: { leaseTtlSeconds: 300, leaseName: 'keepalive', rotate: true, rotateMarginMinutes: 10, autoResume: true }, policies: [], lastRunAt: null });
      const machines = url.pathname.match(/^\/api\/accounts\/([ab])\/machines$/);
      if (machines) return send({ accountId: machines[1], checkedAt: new Date().toISOString(), machines: [{ id: 'm_ports', name: 'ports-test', orgId: 'org_ports', state: 'running', operationId: null, revision: 1, spec: { vcpus: 2, memMiB: 4096 }, runtime: { ready: true }, autoSuspendAfterSeconds: 600, createdAt: stamp, updatedAt: stamp }] });
      const match = url.pathname.match(/^\/api\/accounts\/([ab])\/machines\/m_ports\/ports(?:\/(\d+))?$/);
      if (!match) return send({ error: { code: 'not_found', message: url.pathname } }, 404);
      const id = match[1];
      if (method === 'GET') return readError ? send({ error: { code: 'unavailable', message: 'Could not read the ports.' } }, 503) : send({ enabled, ports: ports[id].map(p => ({ ...p, url: malformedUrl ? 'javascript:alert(1)' : p.url })) });
      const body = request.postDataJSON(); effects.push({ id, method, body });
      if (scopeError) return send({ error: { code: 'insufficient_scope', message: 'Changing ports requires machines:write.' } }, 422);
      if (method === 'POST') {
        let port = ports[id].find(p => p.port === body.port);
        if (!port) { port = { id: id + '_' + body.port, machineId: 'm_ports', port: body.port, url: 'https://preview-' + id + '-' + body.port + '.example.test', createdAt: stamp }; ports[id].push(port); }
        port.name = body.name;
        if (loseWrite) { loseWrite = false; return route.abort('failed'); }
        return send({ port });
      }
      assert.equal(method, 'DELETE'); assert.equal(body.confirmPort, Number(match[2]));
      const existing = ports[id].find(p => p.port === body.confirmPort); assert.equal(body.portId, existing.id);
      ports[id] = ports[id].filter(p => p !== existing);
      if (loseWrite) { loseWrite = false; return route.abort('failed'); }
      return send({ ok: true });
    });
    await page.goto(base); await openMachineAction(page, 'ports-test', 'Ports');
    const modal = page.getByRole('dialog', { name: 'ports-test · Port forwarding', exact: true });
    const button = name => modal.getByRole('button', { name, exact: true });
    const accountSelect = modal.getByLabel('Port account', { exact: true });
    if (await accountSelect.inputValue() !== 'a') await accountSelect.selectOption('a');
    await modal.getByText('No public ports yet', { exact: true }).waitFor(); await button('Publish port').click();
    const nameInput = modal.getByLabel('Port name (optional)', { exact: true });
    await modal.getByLabel('Port number', { exact: true }).fill('3000'); await nameInput.fill('preview'); scopeError = true;
    await button('Publish').click(); await modal.getByText('Changing ports requires machines:write.', { exact: true }).waitFor(); await button('Refresh').click();
    assert.equal(await nameInput.isDisabled(), false); assert.equal(await modal.getByText('Changing ports requires machines:write.', { exact: true }).isVisible(), true);
    scopeError = false; loseWrite = true; await button('Publish').click();
    await modal.getByText(/result is not confirmed yet/).waitFor(); await modal.locator('.port-card').getByText('preview', { exact: true }).waitFor();
    assert.equal(effects.length, 2); assert.equal(await modal.getByText('Port published.', { exact: true }).count(), 0); await button('Cancel').click();
    readError = true; await button('Refresh').click(); await modal.getByText(/Could not read the ports./).waitFor();
    assert.equal(await button('Publish port').isDisabled(), true); assert.equal(await button('Remove forwarding for port 3000').isDisabled(), true);
    readError = false; malformedUrl = true; await button('Refresh').click(); await modal.getByText('Address unavailable', { exact: true }).waitFor(); assert.equal(await modal.locator('a').count(), 0); malformedUrl = false;
    await modal.getByLabel('Port account', { exact: true }).selectOption('b'); await modal.getByText('No public ports yet', { exact: true }).waitFor(); assert.equal(await modal.locator('.port-card').count(), 0);
    await modal.getByLabel('Port account', { exact: true }).selectOption('a'); await modal.locator('.port-card').waitFor();
    enabled = false; await button('Refresh').click(); await modal.getByText(/has not enabled public ports/).waitFor(); assert.equal(await button('Publish port').isDisabled(), true);
    enabled = true; await button('Refresh').click(); await button('Remove forwarding for port 3000').click(); loseWrite = true;
    await button('Remove forwarding').click(); await modal.getByText(/result is not confirmed yet/).waitFor(); await modal.getByText('No public ports yet', { exact: true }).waitFor();
    assert.equal(effects.length, 3); assert.equal(await modal.getByText('Port forwarding removed.', { exact: true }).count(), 0); await button('Keep forwarding').click();
    ports.a = Array.from({ length: 16 }, (_, i) => ({ id: 'a_' + i, machineId: 'm_ports', port: 4000 + i, name: 'service ' + i, url: 'https://preview-' + i + '.example.test', createdAt: stamp }));
    await button('Refresh').click(); await modal.getByText('16 of 16 ports public', { exact: true }).waitFor();
    assert.equal(await button('Publish port').isDisabled(), true); assert.equal(await button('Rename port 4000').isDisabled(), false);
    await page.screenshot({ path: path.join(output, 'ports-errors-and-quota.png') }); assert.deepEqual(pageErrors, []);
  } catch (error) { if (page) await page.screenshot({ path: path.join(output, 'ports-failure.png') }).catch(() => {}); throw error; }
  finally { await context.close(); child.kill(); }
}
