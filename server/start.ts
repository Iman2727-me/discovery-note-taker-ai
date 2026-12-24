// Small Node server: serves the built site and the API. `npm start` runs it on this computer only;
// set HOST=0.0.0.0 (the Dockerfile does) to accept outside connections.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { serveApi } from './http';

try {
  process.loadEnvFile('.env');
} catch {
  /* no .env file; environment variables still count */
}

const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT) || 8080;
const localOnly = host === '127.0.0.1' || host === 'localhost' || host === '::1';

const root = join(process.cwd(), 'dist');
const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
};

createServer(async (req, res) => {
  const path = (req.url ?? '/').split('?')[0];
  if (path.startsWith('/api/')) return serveApi(req, res, localOnly);
  const file = join(root, normalize(path === '/' ? 'index.html' : path));
  try {
    if (!file.startsWith(root + sep)) throw new Error('outside');
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    // One page: unknown addresses get the app.
    const body = await readFile(join(root, 'index.html')).catch(() => null);
    res.writeHead(body ? 200 : 500, { 'content-type': body ? types['.html'] : 'text/plain' });
    res.end(body ?? 'Run "npm run build" first.');
  }
}).listen(port, host, () => console.log(`Open http://localhost:${port}`));
