// Connects Node's request/response to the API handlers. Used by `npm run dev` and `npm start`.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { handle } from './analyze';
import { handleSettings, isLoopbackHost } from './settings';

const MAX_BODY = 4 * 1024 * 1024;

const hostnameOf = (host: string) => {
  try {
    return new URL(`http://${host}`).hostname;
  } catch {
    return '';
  }
};

/** The request comes from this computer and is addressed to it by a local name. */
export function isLocal(remoteAddress: string | undefined, host: string | undefined): boolean {
  return /^(::1$|(::ffff:)?127\.)/.test(remoteAddress ?? '') && isLoopbackHost(hostnameOf(host ?? ''));
}

/** False when another website's page sent the request, so it can't spend the user's credit or change settings. */
export function sameOrigin(h: { origin?: string; host?: string; site?: string | string[] }): boolean {
  if (h.site && h.site !== 'same-origin' && h.site !== 'none') return false;
  if (!h.origin) return true;
  try {
    return new URL(h.origin).host === h.host;
  } catch {
    return false;
  }
}

/** Answers /api/ requests. `localOnly` refuses everything that isn't from this computer. */
export async function serveApi(req: IncomingMessage, res: ServerResponse, localOnly: boolean): Promise<void> {
  const end = (code: number, error: string) => {
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error }));
  };
  try {
    const { host, origin } = req.headers;
    const local = isLocal(req.socket.remoteAddress, host);
    if (!sameOrigin({ origin, host, site: req.headers['sec-fetch-site'] }) || (localOnly && !local)) return end(403, 'forbidden');
    const path = (req.url ?? '').split('?')[0];
    if (path !== '/api/analyze' && path !== '/api/settings') return end(404, 'not-found');
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > MAX_BODY) return end(413, 'too-large');
      chunks.push(c as Buffer);
    }
    const request = new Request(`http://localhost${path}`, {
      method: req.method,
      headers: { 'content-type': 'application/json' },
      body: req.method === 'POST' ? Buffer.concat(chunks) : undefined,
    });
    const r = path === '/api/settings' ? await handleSettings(request, local) : await handle(request);
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(await r.text());
  } catch (e) {
    console.error('api failed', e instanceof Error ? e.message : 'unknown');
    if (!res.headersSent) end(500, 'failed');
  }
}
