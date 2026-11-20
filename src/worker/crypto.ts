import { PanelError } from './errors';
function decode(value: string): Uint8Array<ArrayBuffer> {
  try { return Uint8Array.from(atob(value), c => c.charCodeAt(0)); }
  catch { throw new PanelError(503, 'encryption_configuration', 'The credential encryption key configuration is invalid.'); }
}
function encode(bytes: Uint8Array): string { return btoa(String.fromCharCode(...bytes)); }
async function key(secret: string) {
  const bytes = decode(secret || '');
  if (bytes.length !== 32) throw new PanelError(503, 'encryption_configuration', 'The credential encryption key is invalid. Check the sign-in configuration or sign in again.');
  return crypto.subtle.importKey('raw', bytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}
export async function encryptKey(value: string, secret: string, accountId: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({
    name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(accountId + ':v1'),
  }, await key(secret), new TextEncoder().encode(value));
  return { ciphertext: encode(new Uint8Array(ciphertext)), iv: encode(iv) };
}
export async function decryptKey(ciphertext: string, iv: string, secret: string, accountId: string) {
  const cryptoKey = await key(secret);
  try {
    const plain = await crypto.subtle.decrypt({
      name: 'AES-GCM', iv: decode(iv), additionalData: new TextEncoder().encode(accountId + ':v1'),
    }, cryptoKey, decode(ciphertext));
    return new TextDecoder().decode(plain);
  } catch {
    throw new PanelError(503, 'credential_decryption', 'The account credential cannot be decrypted. Check the encryption key or replace the account API key.');
  }
}
