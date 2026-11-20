export interface PublicPort {
  id: string;
  machineId: string;
  port: number;
  name: string;
  url: string;
  createdAt: string;
}

export interface PublicPortOverview { enabled: boolean; ports: PublicPort[] }
export const maxPublicPorts = 16;

export function portInputError(port: unknown, name: unknown): string {
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1024 || port > 65535)
    return 'The port number must be an integer from 1024 to 65535.';
  if (port === 5901 || port === 6768) return '5901 and 6768 are reserved platform ports and cannot be made public.';
  if (typeof name !== 'string' || Array.from(name).length > 100 || /[\u0000-\u001f\u007f]/.test(name))
    return 'The port name can be up to 100 characters and cannot contain control characters.';
  return '';
}

export function publicPortUrl(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 2048 || /[\s\u0000-\u001f\u007f]/.test(value)) return '';
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
}
