import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
const openMachineAction = async (page, name, label) => {
  await page.getByRole('button', { name: 'View details for ' + name, exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: label, exact: true }).click();
};

export async function checkFileViews(page, output) {
  await openMachineAction(page, 'development', 'Files');
  const modal = page.getByRole('dialog', { name: 'development · Files', exact: true });
  const button = name => modal.getByRole('button', { name, exact: true });
  const go = async value => { await modal.getByLabel('File path', { exact: true }).fill(value); await button('Go').click(); await page.waitForFunction(() => !document.querySelector('.file-loading')); };
  await modal.locator('[data-file="README.md"]').waitFor();
  await button('New folder').click(); await modal.getByLabel('Folder name', { exact: true }).fill('test-folder'); await button('Create folder').click();
  await modal.locator('[data-file="test-folder"]').waitFor();
  await button('Rename test-folder').click(); await modal.getByLabel('New name', { exact: true }).fill('renamed folder'); await button('Save name').click();
  await modal.locator('[data-file="renamed folder"]').waitFor();
  await button('Upload files').click(); await modal.getByLabel('Destination folder', { exact: true }).fill('/data/home/renamed folder/subfolder');
  await modal.getByLabel('Create missing folders automatically', { exact: true }).check();
  const text = '# Heading\n<svg onload=alert(1)>preview as-is</svg>\n', binary = Buffer.from([0, 255, 1, 254, 10, 13, 0]);
  await modal.getByLabel('Choose files', { exact: true }).setInputFiles([
    { name: 'hello.txt', mimeType: 'text/plain', buffer: Buffer.from(text) },
    { name: 'bytes.bin', mimeType: 'application/octet-stream', buffer: binary },
  ]);
  await button('Start upload (2)').click();
  await page.waitForFunction(() => [...document.querySelectorAll('.file-upload-status')].filter(e => e.textContent.includes('Upload complete')).length === 2);
  await page.waitForFunction(() => !document.querySelector('.file-loading'));
  await page.screenshot({ path: path.join(output, 'files-desktop.png') });
  await go('/data/home/renamed folder/subfolder'); await modal.locator('[data-file="hello.txt"]').waitFor();
  await button('Hide upload').click(); await modal.locator('[data-file="hello.txt"] .file-open').click();
  await modal.locator('.file-preview pre').waitFor(); assert.equal(await modal.locator('pre').textContent(), text); assert.equal(await modal.locator('.file-preview svg[onload]').count(), 0);
  await button('Parent directory').click(); await modal.locator('[data-file="bytes.bin"]').waitFor();
  const downloading = page.waitForEvent('download'); await button('Download bytes.bin').click(); const download = await downloading;
  assert.equal(download.suggestedFilename(), 'bytes.bin'); const destination = path.join(output, 'files-downloaded.bin'); await download.saveAs(destination); assert.deepEqual(await readFile(destination), binary);
  await button('Upload files').click(); await button('Prepare a new upload').click();
  await modal.getByLabel('Destination folder', { exact: true }).fill('/data/home/renamed folder/subfolder');
  await modal.getByLabel('Choose files', { exact: true }).setInputFiles({ name: 'hello.txt', mimeType: 'text/plain', buffer: Buffer.from('overwritten content') });
  await button('Start upload (1)').click(); await button('Overwrite').waitFor();
  await button('Overwrite').click(); await modal.locator('.file-upload-status').getByText('Upload complete', { exact: true }).waitFor();
  await page.waitForFunction(() => !document.querySelector('.file-loading'));
  const original = page.viewportSize(); await page.setViewportSize({ width: 390, height: 844 });
  assert.ok((await modal.boundingBox()).width <= 390); assert.ok(await modal.evaluate(e => e.scrollWidth <= e.clientWidth + 1));
  await page.screenshot({ path: path.join(output, 'files-mobile.png') }); await page.setViewportSize(original);
  await button('Hide upload').click(); await modal.locator('[data-file="hello.txt"] .file-open').click(); await modal.getByText('overwritten content', { exact: true }).waitFor();
  await go('/data/home'); await button('Delete renamed folder').click();
  assert.equal(await button('Confirm delete').isDisabled(), true); await modal.getByLabel('Enter the full path to confirm', { exact: true }).fill('renamed folder'); assert.equal(await button('Confirm delete').isDisabled(), true);
  await modal.getByLabel('Enter the full path to confirm', { exact: true }).fill('/data/home/renamed folder'); await button('Confirm delete').click();
  await modal.locator('[data-file="renamed folder"]').waitFor({ state: 'detached' }); await button('Close').click();
  await page.getByRole('button', { name: 'View details for development', exact: true }).click(); await page.getByRole('dialog').getByRole('button', { name: 'Files', exact: true }).click();
  await modal.locator('[data-file="README.md"]').waitFor(); await button('Close').click();
}

export async function checkFileFailures(browser, root, output) {
  const base = 'http://127.0.0.1:4184';
  const child = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), '--mode', 'test', '--host', '127.0.0.1', '--port', '4184', '--strictPort'], { cwd: root, env: { ...process.env, VITE_DEMO: 'false' }, windowsHide: true, stdio: 'ignore' });
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  const stamp = new Date().toISOString(), libraries = { a: new Map(), b: new Map() }, writes = [], errors = [];
  let page, readError = false, mode = '', release;
  // Real HTTP uploads are necessary: intercepted fulfill() responses suppress native XHR upload progress.
  const uploadServer = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, base), id = url.pathname.split('/')[3], files = libraries[id], target = url.searchParams.get('path');
      assert.equal(request.headers['x-panel-request'], '1'); assert.equal(request.headers['content-type'], 'application/octet-stream');
      const chunks = []; for await (const chunk of request) chunks.push(chunk);
      const bytes = Buffer.concat(chunks), overwrite = url.searchParams.get('overwrite') === 'true'; writes.push({ id, target, bytes, overwrite });
      const send = (json, status = 200) => { response.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': base, 'Access-Control-Allow-Credentials': 'true' }); response.end(JSON.stringify(json)); };
      if (mode === 'auth') return send({ error: { code: 'authentication_required', message: 'Your session expired. Sign in again.' } }, 401);
      if (mode === 'scope') return send({ error: { code: 'insufficient_scope', message: 'File management requires machines:write.' } }, 422);
      if (files.has(target) && !overwrite) return send({ error: { code: 'file_exists', message: 'The target already exists. Confirm overwriting this file.' } }, 409);
      if (mode === 'hold') await new Promise(resolve => { release = resolve; });
      files.set(target, bytes);
      if (mode === 'lost') return send({ error: { code: 'upstream_unreachable', message: 'The upload result is not confirmed yet. Refresh the folder to check.' } }, 502);
      send({ path: target, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), mode: '0644', created: true }, 201);
    } catch (e) { errors.push(e.message); response.destroy(); }
  });
  await new Promise(resolve => uploadServer.listen(0, '127.0.0.1', resolve));
  const uploadOrigin = 'http://127.0.0.1:' + uploadServer.address().port;
  try {
    let ready = false; for (let i = 0; i < 100; i++) { try { ready = (await fetch(base)).ok; } catch {} if (ready) break; await new Promise(r => setTimeout(r, 150)); }
    assert.ok(ready, 'file fixture did not start');
    page = await context.newPage(); page.on('pageerror', e => errors.push(e.message));
    await page.route('**/api/**', async route => {
      const request = route.request(), url = new URL(request.url()), method = request.method();
      const send = (json, status = 200) => route.fulfill({ status, json });
      if (url.pathname === '/api/session') return send({ authenticated: true, setupRequired: false, username: 'test-admin', demo: false });
      if (url.pathname === '/api/accounts') return send({ accounts: ['a', 'b'].map(id => ({ id, label: 'Account ' + id, enabled: true, login: id, userId: id, email: '', keySuffix: 'test', createdAt: stamp, updatedAt: stamp })) });
      if (url.pathname === '/api/actions') return send({ actions: [] });
      if (url.pathname === '/api/keepalive') return send({ intervalMinutes: 1, maxMachines: 20, settings: { leaseTtlSeconds: 300, leaseName: 'keepalive', rotate: true, rotateMarginMinutes: 10, autoResume: true }, policies: [], lastRunAt: null });
      const machines = url.pathname.match(/^\/api\/accounts\/([ab])\/machines$/);
      if (machines) return send({ accountId: machines[1], checkedAt: new Date().toISOString(), machines: [{ id: 'm_files', name: 'files-test', orgId: 'org_files', state: 'running', operationId: null, revision: 1, spec: { vcpus: 2, memMiB: 4096 }, runtime: { ready: true }, autoSuspendAfterSeconds: 600, createdAt: stamp, updatedAt: stamp }] });
      const match = url.pathname.match(/^\/api\/accounts\/([ab])\/machines\/m_files\/files(\/content)?$/);
      if (!match) return send({ error: { code: 'not_found', message: url.pathname } }, 404);
      const id = match[1], files = libraries[id], target = url.searchParams.get('path');
      if (method === 'PUT') return mode === 'network' ? route.abort('failed') : route.continue({ url: uploadOrigin + url.pathname + url.search });
      if (method === 'GET') {
        if (readError) return send({ error: { code: 'unavailable', message: 'Reading files failed temporarily.' } }, 503);
        const file = files.get(target), meta = { size: file?.length || 0, mode: '-rw-r--r--', modTime: stamp, binary: false, truncated: false };
        return send({ ...meta, path: target, type: file ? 'file' : 'dir', content: file?.toString() || '', entries: [...files].map(([p, b]) => ({ ...meta, name: p.split('/').at(-1), type: 'file', size: b.length })) });
      }
      return send({ error: { code: 'not_found', message: 'Unknown method' } }, 404);
    });
    await page.goto(base); await openMachineAction(page, 'files-test', 'Files');
    const modal = page.getByRole('dialog', { name: 'files-test · Files', exact: true });
    const button = name => modal.getByRole('button', { name, exact: true });
    await modal.getByLabel('File account', { exact: true }).selectOption('a');
    await modal.getByText('This folder is empty', { exact: true }).waitFor();
    await button('Upload files').click();
    const bytes = Buffer.from(Array.from({ length: 20000 }, (_, i) => i % 256));
    async function choose(name) { await modal.getByLabel('Choose files', { exact: true }).setInputFiles({ name, mimeType: 'application/octet-stream', buffer: bytes }); }
    mode = 'hold'; await choose('raw.bin'); await button('Start upload (1)').click();
    await page.waitForFunction(() => document.querySelector('.file-upload-status')?.textContent.includes('Waiting for the server…'));
    assert.equal(await modal.getByLabel('Destination folder', { exact: true }).isDisabled(), true); assert.equal(await modal.getByLabel('File account', { exact: true }).isDisabled(), true);
    await button('Close').click(); assert.equal(await modal.isVisible(), true); assert.equal(await modal.getByText('Upload complete', { exact: true }).count(), 0);
    assert.deepEqual(writes[0].bytes, bytes); mode = ''; release(); release = undefined;
    await modal.getByText('Upload complete', { exact: true }).waitFor();
    await choose('raw.bin'); await button('Start upload (1)').click(); await button('Overwrite').waitFor(); assert.equal(writes.at(-1).overwrite, false);
    await button('Overwrite').click(); await modal.getByText('Upload complete', { exact: true }).waitFor(); assert.equal(writes.at(-1).overwrite, true);
    mode = 'lost'; await choose('lost.bin'); await button('Start upload (1)').click(); await modal.getByText('The upload result is not confirmed yet. Refresh the folder to check.', { exact: true }).waitFor();
    await modal.locator('[data-file="lost.bin"]').waitFor(); assert.equal(await modal.getByText('Upload complete', { exact: true }).count(), 0); assert.equal(writes.length, 4); mode = '';
    readError = true; await button('Refresh').click(); await modal.getByText(/Reading files failed temporarily./).waitFor(); assert.equal(await button('Upload files').isDisabled(), true); assert.equal(await button('Upload again').isDisabled(), true);
    readError = false; await button('Refresh').click(); await page.waitForFunction(() => !document.querySelector('.file-loading'));
    mode = 'network'; await choose('network.bin'); await button('Start upload (1)').click(); await modal.getByText('The connection dropped. The upload result is not confirmed yet.', { exact: true }).waitFor(); assert.equal(writes.length, 4);
    mode = 'scope'; await choose('scope.bin'); await button('Start upload (1)').click(); await modal.getByText('File management requires machines:write.', { exact: true }).waitFor(); mode = '';
    await modal.getByLabel('File account', { exact: true }).selectOption('b'); await modal.getByText('This folder is empty', { exact: true }).waitFor(); assert.equal(await modal.locator('.file-upload-item').count(), 0);
    await button('Upload files').click(); mode = 'hold';
    await modal.getByLabel('Choose files', { exact: true }).setInputFiles([{ name: 'cancel.bin', mimeType: 'application/octet-stream', buffer: bytes }, { name: 'later.bin', mimeType: 'application/octet-stream', buffer: bytes }]);
    await button('Start upload (2)').click(); await page.waitForFunction(() => document.querySelector('.file-upload-status')?.textContent.includes('Waiting for the server…')); const count = writes.length;
    await button('Cancel upload').click(); await modal.getByText('Upload cancelled. Refresh the folder to check whether the file was saved.', { exact: true }).waitFor();
    mode = ''; release?.(); release = undefined; assert.equal(writes.length, count); assert.equal(await modal.getByText('Not uploaded yet', { exact: true }).count(), 1);
    await page.screenshot({ path: path.join(output, 'files-errors.png') });
    mode = 'auth'; await choose('session.bin'); await button('Start upload (1)').click(); await page.getByRole('heading', { name: 'Sign in to your console', exact: true }).waitFor();
    assert.deepEqual(errors, []);
  } catch (e) { if (page) await page.screenshot({ path: path.join(output, 'files-failure.png'), fullPage: true }).catch(() => {}); throw e; }
  finally { release?.(); await context.close(); uploadServer.closeAllConnections(); await new Promise(resolve => uploadServer.close(resolve)); child.kill(); }
}
