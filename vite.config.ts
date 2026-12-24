import { defineConfig } from 'vitest/config';
import { loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { BRAND } from './src/brand';

// In `npm run dev`, serve /api/ from server/ so AI help works locally.
// Keys come from a .env file (see .env.example) or from "Connect AI" in the app; they stay on this computer.
function localApi(): Plugin {
  return {
    name: 'local-api',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith('/api/')) return next();
        try {
          const { serveApi } = await server.ssrLoadModule('/server/http.ts');
          await serveApi(req, res, true);
        } catch (e) {
          next(e);
        }
      });
    },
  };
}

/** Fills the page title and description from src/brand.ts. The dev server's title says dev, so tabs don't get mixed up. */
function brandPage(): Plugin {
  let dev = false;
  return {
    name: 'brand-page',
    configResolved(c) {
      dev = c.command === 'serve';
    },
    transformIndexHtml: (html) => html.replace('%BRAND_TITLE%', `${BRAND.name} ${BRAND.suffix}`.trim() + (dev ? ' (dev)' : '')).replace('%BRAND_DESCRIPTION%', BRAND.description),
  };
}

// `npm run build:demo` makes one self-contained HTML file (dist-demo/index.html)
// for sharing as a click-through demo. The normal build is served by `npm start` or a host.
export default defineConfig(({ mode }) => {
  // Re-read on every dev-server restart (Vite restarts itself when .env changes). Tests never load keys.
  if (mode !== 'test') for (const [k, v] of Object.entries(loadEnv(mode, process.cwd(), ['ANTHROPIC_', 'OPENAI_', 'AI_']))) if (v) process.env[k] = v;
  return {
    plugins: [react(), localApi(), brandPage(), ...(mode === 'demo' ? [viteSingleFile()] : [])],
    // No live reloading: the open page only changes when you refresh it yourself.
    // Set VITE_LIVE_RELOAD=1 to turn it back on.
    server: { hmr: process.env.VITE_LIVE_RELOAD === '1' },
    build: mode === 'demo' ? { outDir: 'dist-demo' } : {},
    test: { environment: 'node' },
  };
});
