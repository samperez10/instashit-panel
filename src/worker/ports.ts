import { maxPublicPorts, portInputError, publicPortUrl, type PublicPort, type PublicPortOverview } from '../shared/ports';
import { PanelError } from './errors';
import type { Instabox } from './instabox';
import { resourceBody, resourceId, type ResourceAccess, type ResourceApp, type ResourceContext } from './resource-context';

function malformed(): never {
  throw new PanelError(502, 'invalid_port_response', 'InstaBox returned incomplete port data. Refresh and try again.');
}

function portView(raw: any, machineId: string): PublicPort {
  if (!raw || typeof raw.id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(raw.id) || raw.machineId !== machineId ||
      portInputError(raw.port, raw.name) || typeof raw.url !== 'string' || typeof raw.createdAt !== 'string' || !Number.isFinite(Date.parse(raw.createdAt))) malformed();
  // Only return display fields; never turn an upstream value into an executable link.
  return { id: raw.id, machineId, port: raw.port, name: raw.name, url: publicPortUrl(raw.url), createdAt: raw.createdAt };
}

async function request(remote: Instabox, path: string, init?: RequestInit): Promise<any> {
  try { return await remote.request(path, init); }
  catch (error) {
    if (error instanceof PanelError) {
      if (error.code === 'insufficient_scope')
        throw new PanelError(422, error.code, 'Viewing ports requires machines:read; publishing, renaming, and removing port forwarding require machines:write. Replace the key in the account settings.');
      if (error.status === 429)
        throw new PanelError(429, error.code, 'The port quota or request rate is limited; each machine can expose at most 16 ports. Refresh the list and try again later.', true);
      if (error.status === 503)
        throw new PanelError(503, error.code, 'The InstaBox public port service is temporarily unavailable. Refresh later.', true);
      if (error.status === 400)
        throw new PanelError(400, error.code, 'The platform rejected the port or name. Check the port range, platform-reserved ports, and name length.');
    }
    throw error;
  }
}

async function overview(remote: Instabox, path: string, machineId: string): Promise<PublicPortOverview> {
  const raw = await request(remote, path);
  if (!raw || typeof raw.enabled !== 'boolean' || !Array.isArray(raw.ports) || raw.ports.length > maxPublicPorts) malformed();
  const ports = raw.ports.map((p: unknown) => portView(p, machineId)) as PublicPort[];
  if (new Set(ports.map(p => p.port)).size !== ports.length || new Set(ports.map(p => p.id)).size !== ports.length) malformed();
  return { enabled: raw.enabled, ports: ports.sort((a, b) => a.port - b.port) };
}

export function registerPortRoutes(app: ResourceApp, access: ResourceAccess) {
  const route = '/api/accounts/:id/machines/:machineId/ports';
  async function context(c: ResourceContext) {
    const machineId = resourceId(c.req.param('machineId'));
    const account = await access.account(c.env.DB, resourceId(c.req.param('id')));
    return { machineId, remote: await access.remote(c.get('identity'), account), path: '/v1/machines/' + encodeURIComponent(machineId) + '/ports' };
  }
  app.get(route, async c => {
    const { remote, path, machineId } = await context(c);
    return c.json(await overview(remote, path, machineId));
  });
  app.post(route, async c => {
    const body = await resourceBody(c);
    const error = portInputError(body.port, body.name);
    if (error) throw new PanelError(400, 'invalid_public_port', error);
    const { remote, path, machineId } = await context(c);
    const port = portView(await request(remote, path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ port: body.port, name: body.name }),
    }), machineId);
    if (port.port !== body.port) malformed();
    return c.json({ port });
  });
  app.delete(route + '/:port', async c => {
    const value = c.req.param('port') || '';
    const port = Number(value);
    if (!/^[1-9][0-9]{3,4}$/.test(value) || portInputError(port, ''))
      throw new PanelError(400, 'invalid_public_port', 'The port number is invalid.');
    const body = await resourceBody(c);
    if (body.confirmPort !== port || typeof body.portId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(body.portId))
      throw new PanelError(400, 'port_confirmation_required', 'Confirm the port whose forwarding to remove.');
    const { remote, path, machineId } = await context(c);
    const current = (await overview(remote, path, machineId)).ports.find(p => p.port === port);
    if (!current) return c.json({ ok: true });
    if (current.id !== body.portId)
      throw new PanelError(409, 'port_changed', 'This port was republished. Refresh the list and confirm the new forwarding address.');
    await request(remote, path + '/' + port, { method: 'DELETE' });
    return c.json({ ok: true });
  });
}
