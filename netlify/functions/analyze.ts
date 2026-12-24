import { handle } from '../../server/analyze';
import { sameOrigin } from '../../server/http';

export default (req: Request) =>
  sameOrigin({ origin: req.headers.get('origin') ?? undefined, site: req.headers.get('sec-fetch-site') ?? undefined, host: new URL(req.url).host })
    ? handle(req)
    : new Response('{"error":"forbidden"}', { status: 403, headers: { 'content-type': 'application/json' } });

export const config = { path: '/api/analyze' };
