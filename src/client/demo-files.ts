import type { Account, Machine } from '../shared/types';
import { ApiError } from './api';
import { baseName, filePath, joinPath, maxPreviewBytes, maxUploadBytes, uploadChunkBytes, parentPath, type FileView, type FileWritten, type UploadState } from '../shared/files';
type DemoNode = { directory: boolean; blob: Blob; time: string };
const libraries = new Map<string, Map<string, DemoNode>>();
const uploads = new Map<string, { accountId: string; path: string; size: number; parents: boolean; parts: Map<number, { blob: Blob; sha256: string }>; result?: FileWritten }>();
const node = (directory: boolean, content = ''): DemoNode => ({ directory, blob: new Blob([content]), time: new Date().toISOString() });
function library(id: string) {
  if (!libraries.has(id)) libraries.set(id, new Map([
    ['/', node(true)], ['/data', node(true)], ['/data/home', node(true)], ['/data/home/workspace', node(true)],
    ['/data/home/README.md', node(false, '# Welcome to the file manager\n\nChoose a folder and upload files, or enter a full destination folder.\nDemo files stay in this page\'s memory only.\n')],
    ['/data/home/workspace/example.txt', node(false, 'Hello, InstaBox!\n')],
  ]));
  return libraries.get(id)!;
}
export async function demoFiles(url: URL, method: string, rawBody: unknown, accounts: Account[], machines: Record<string, Machine[]>): Promise<unknown> {
  const match = url.pathname.match(/^\/api\/accounts\/([^/]+)\/machines\/([^/]+)\/files(.*)$/);
  if (!match) return undefined;
  const [, accountId, machineId, operation] = match;
  if (!accounts.some(a => a.id === accountId && a.enabled)) throw new ApiError('account_disabled', 'The account does not exist or is disabled.', 409);
  const machine = machines[accountId]?.find(m => m.id === machineId);
  if (!machine) throw new ApiError('not_found', 'The machine does not exist.', 404);
  if (machine.state !== 'running') throw new ApiError('machine_not_running', 'The machine is not running. Resume or start it first.', 409);
  if (operation.startsWith('/uploads')) return demoUpload(url, method, rawBody, accountId, machineId, operation);
  const body = rawBody as Record<string, any> | undefined;
  const entries = library(machineId), path = filePath(method === 'GET' || method === 'PUT' ? url.searchParams.get('path') || '/data/home' : body?.path);
  const entry = entries.get(path);
  if (method === 'GET') {
    if (!entry) throw new ApiError('not_found', 'The path does not exist.', 404);
    if (operation === '/content') {
      if (entry.directory) throw new ApiError('not_a_file', 'A folder cannot be downloaded.', 409);
      return entry.blob;
    }
    const bytes = new Uint8Array(await entry.blob.slice(0, maxPreviewBytes).arrayBuffer());
    let content = '', binary = false;
    try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes); binary = bytes.includes(0); } catch { binary = true; }
    const view: FileView = { path, type: entry.directory ? 'dir' : 'file', mode: entry.directory ? 'drwxr-xr-x' : '-rw-r--r--', modTime: entry.time,
      size: entry.blob.size, content: binary ? '' : content, binary, truncated: entry.blob.size > maxPreviewBytes,
      entries: [...entries].filter(([p]) => p !== path && parentPath(p) === path).map(([p, n]) => ({ name: baseName(p), type: n.directory ? 'dir' as const : 'file' as const, size: n.blob.size, mode: n.directory ? 'drwxr-xr-x' : '-rw-r--r--', modTime: n.time })) };
    view.entries.sort((a, b) => Number(b.type === 'dir') - Number(a.type === 'dir') || a.name.localeCompare(b.name));
    return view;
  }
  if (path === '/') throw new ApiError('root_protected', 'The root directory cannot be changed.', 400);
  if (method === 'PUT' && operation === '/content') {
    if (!(rawBody instanceof Blob) || rawBody.size > maxUploadBytes) throw new ApiError('file_too_large', 'Each file can be up to 95 MiB.', 413);
    if (entry && url.searchParams.get('overwrite') !== 'true') throw new ApiError('file_exists', 'The target already exists. Confirm overwriting this file.', 409);
    if (entry?.directory) throw new ApiError('not_a_file', 'The target is a folder.', 409);
    function ensureParent(p: string) {
      if (entries.has(p)) { if (!entries.get(p)!.directory) throw new ApiError('not_a_file', 'The target path is not a folder.', 409); return; }
      if (url.searchParams.get('parents') !== 'true') throw new ApiError('missing_parent', 'The destination folder does not exist. Create it first or enable automatic folder creation.', 404);
      ensureParent(parentPath(p)); entries.set(p, node(true));
    }
    ensureParent(parentPath(path));
    const hash = await crypto.subtle.digest('SHA-256', await rawBody.arrayBuffer());
    entries.set(path, { directory: false, blob: rawBody, time: new Date().toISOString() });
    const result: FileWritten = { path, size: rawBody.size, mode: '0644', created: !entry, sha256: [...new Uint8Array(hash)].map(v => v.toString(16).padStart(2, '0')).join('') };
    return result;
  }
  if (method === 'POST' && operation === '/directory') {
    if (entry) throw new ApiError('file_exists', 'A folder with this name already exists.', 409);
    if (!entries.get(parentPath(path))?.directory) throw new ApiError('missing_parent', 'The parent folder does not exist.', 404);
    entries.set(path, node(true)); return { ok: true, path };
  }
  if (!entry) throw new ApiError('not_found', 'The path does not exist.', 404);
  if (method === 'PATCH') {
    const target = joinPath(parentPath(path), body?.name);
    if (entries.has(target)) throw new ApiError('file_exists', 'The new name already exists.', 409);
    for (const [p, n] of [...entries]) if (p === path || p.startsWith(path + '/')) { entries.delete(p); entries.set(target + p.slice(path.length), n); }
    return { ok: true, path: target };
  }
  if (method === 'DELETE') {
    if (body?.confirmPath !== path || (entry.directory && body?.recursive !== true)) throw new ApiError('file_confirmation_required', 'Enter the full path to confirm deletion.', 400);
    for (const p of entries.keys()) if (p === path || p.startsWith(path + '/')) entries.delete(p);
    return { ok: true };
  }
  throw new ApiError('not_found', 'The endpoint does not exist.', 404);
}

async function demoUpload(url: URL, method: string, rawBody: any, accountId: string, machineId: string, operation: string) {
  const parts = operation.split('/'), id = parts[2] || rawBody?.uploadId, key = machineId + ':' + id;
  const entries = library(machineId);
  if (operation === '/uploads' && method === 'POST' && !uploads.has(key)) {
    const path = filePath(rawBody.path);
    if (entries.has(path) && !rawBody.overwrite) throw new ApiError('file_exists', 'The target already exists. Confirm overwriting this file.', 409);
    uploads.set(key, { accountId, path, size: rawBody.size, parents: rawBody.parents, parts: new Map() });
  }
  const upload = uploads.get(key);
  if (!upload || upload.accountId !== accountId || (parts[2] && (rawBody?.ticket || rawBody?.headers?.['X-Upload-Ticket']) !== 'demo-' + id)) throw new ApiError('invalid_upload_ticket', 'The demo upload does not exist.', 400);
  if (method === 'DELETE') { uploads.delete(key); return { ok: true }; }
  if (method === 'PUT' && parts[3] === 'parts') {
    const index = Number(parts[4]), blob = rawBody.blob as Blob;
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())), v => v.toString(16).padStart(2, '0')).join('');
    if (hash !== rawBody.headers['X-Chunk-SHA256']) throw new ApiError('upload_part_invalid', 'The part could not be verified.', 400);
    if (upload.parts.has(index) && upload.parts.get(index)!.sha256 !== hash) throw new ApiError('upload_part_conflict', 'The part does not match the original file.', 409);
    upload.parts.set(index, { blob, sha256: hash });
  }
  if (parts[3] === 'finish' && !upload.result) {
    if (entries.has(upload.path) && !rawBody.overwrite) throw new ApiError('file_exists', 'The target already exists. Confirm overwriting this file.', 409);
    const count = Math.ceil(upload.size / uploadChunkBytes), chunks: Blob[] = [];
    for (let i = 0; i < count; i++) { const part = upload.parts.get(i); if (!part) throw new ApiError('upload_incomplete', 'The parts are incomplete.', 409); chunks.push(part.blob); }
    function parent(p: string) {
      if (entries.get(p)?.directory) return;
      if (entries.has(p) || !upload!.parents) throw new ApiError('missing_parent', 'The destination folder does not exist.', 404);
      parent(parentPath(p)); entries.set(p, node(true));
    }
    parent(parentPath(upload.path));
    const blob = new Blob(chunks);
    // Demo keeps Blob references without reading a multi-GiB file into memory.
    // The synthetic hash is only a demo fixture; production hashes the complete file on the machine.
    upload.result = { path: upload.path, size: blob.size, sha256: '0'.repeat(64), mode: '0644', created: !entries.has(upload.path) };
    entries.set(upload.path, { directory: false, blob, time: new Date().toISOString() });
  }
  const state: UploadState = { path: upload.path, state: upload.result ? 'complete' : 'uploading', parts: [...upload.parts].map(([index, part]) => ({ index, sha256: part.sha256 })), ...(upload.result ? { result: upload.result } : {}) };
  return { ...state, uploadId: id, chunkSize: uploadChunkBytes, ticket: 'demo-' + id };
}
