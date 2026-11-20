import { ApiError, isDemo } from './api';
import { baseName, maxMultipartBytes, maxUploadBytes, type FileWritten } from '../shared/files';
import { multipartUpload } from './multipart-api';

export async function uploadFile(base: string, file: File, path: string, parents: boolean, overwrite: boolean, signal: AbortSignal, progress: (percent: number, detail?: string) => void): Promise<FileWritten> {
  if (file.size > maxMultipartBytes) throw new ApiError('file_too_large', 'Each file can be up to 20 GiB.', 413);
  if (file.size > maxUploadBytes) {
    return multipartUpload(base, file, path, parents, overwrite, signal, progress);
  }
  const url = base + '/content?' + new URLSearchParams({ path, parents: String(parents), overwrite: String(overwrite) });
  if (isDemo) {
    const { demoRequest } = await import('./demo');
    const result = await demoRequest(url, { method: 'PUT', body: file, signal }) as FileWritten;
    progress(100); return result;
  }
  const result = await sendBlob<FileWritten>(url, file, signal, progress);
  if (!result || result.size !== file.size || typeof result.path !== 'string' || !/^[0-9a-f]{64}$/i.test(result.sha256))
    throw new ApiError('upload_response_invalid', 'The upload result is not confirmed yet. Refresh the folder to check.', 502);
  return result;
}
export async function sendBlob<T>(url: string, file: Blob, signal: AbortSignal, progress: (percent: number) => void, headers: Record<string, string> = {}): Promise<T> {
  if (isDemo) {
    const { demoRequest } = await import('./demo');
    const value = await demoRequest(url, { method: 'PUT', body: { blob: file, headers }, signal }); progress(100); return value as T;
  }
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    const finish = (error?: ApiError, value?: T) => {
      signal.removeEventListener('abort', abort);
      if (error) reject(error); else resolve(value!);
    };
    xhr.open('PUT', url); xhr.timeout = 15 * 60 * 1000;
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('X-Panel-Request', '1');
    xhr.setRequestHeader('Accept', 'application/json');
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = e => { if (e.lengthComputable) progress(Math.round(e.loaded / e.total * 100)); };
    xhr.onerror = () => finish(new ApiError('network_error', 'The connection dropped. The upload result is not confirmed yet.'));
    xhr.ontimeout = () => finish(new ApiError('upload_timeout', 'The upload timed out. The result is not confirmed yet.'));
    xhr.onabort = () => finish(new ApiError('upload_cancelled', 'Upload cancelled. Refresh the folder to check whether the file was saved.'));
    xhr.onload = () => {
      if (!xhr.getResponseHeader('Content-Type')?.includes('application/json')) {
        finish(new ApiError('upload_response_invalid', 'Did not receive a valid upload result. Refresh the folder to check.', xhr.status >= 400 ? xhr.status : 502)); return;
      }
      let value: any;
      try { value = JSON.parse(xhr.responseText); }
      catch { finish(new ApiError('upload_response_invalid', 'The upload result is not confirmed yet. Refresh the folder to check.', 502)); return; }
      if (xhr.status < 200 || xhr.status >= 300) {
        finish(new ApiError(value.error?.code || 'upload_failed', value.error?.message || 'The upload could not be completed. Please try again later.', xhr.status)); return;
      }
      finish(undefined, value);
    };
    if (signal.aborted) { finish(new ApiError('upload_cancelled', 'Upload cancelled.')); return; }
    signal.addEventListener('abort', abort, { once: true });
    xhr.send(file);
  });
}

export async function downloadFile(base: string, path: string) {
  let href = base + '/content?' + new URLSearchParams({ path });
  if (isDemo) {
    const { demoRequest } = await import('./demo');
    href = URL.createObjectURL(await demoRequest(href, {}) as Blob);
  }
  const anchor = document.createElement('a');
  anchor.href = href; anchor.download = baseName(path); anchor.rel = 'noopener';
  document.body.appendChild(anchor); anchor.click(); anchor.remove();
  if (isDemo) setTimeout(() => URL.revokeObjectURL(href), 60000);
}
