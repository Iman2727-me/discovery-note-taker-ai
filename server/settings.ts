// Which AI to use, and with whose key. Two ways to set it:
//   1. Environment variables or a .env file (stays on disk, works everywhere)
//   2. "Connect AI" in the app (kept in this server's memory until it stops; local use only)
// The key never goes back to the browser: status() reports everything except the key.
import Anthropic from '@anthropic-ai/sdk';

export type Provider = 'anthropic' | 'openai-compatible';
export interface AiSettings {
  provider: Provider;
  apiKey: string;
  model: string;
  /** Only for OpenAI-compatible services, e.g. https://api.openai.com/v1 */
  baseUrl?: string;
}

export const DEFAULT_CLAUDE_MODEL = 'claude-opus-5-5';
const OPENAI_URL = 'https://api.openai.com/v1';

// On globalThis so the setting survives the dev server reloading this module.
const store = globalThis as typeof globalThis & { __dntAi?: AiSettings | null };

const cleanUrl = (u: string) => u.trim().replace(/\/+$/, '');

function fromEnv(): AiSettings | null {
  const e = process.env;
  const claude = (): AiSettings | null => (e.ANTHROPIC_API_KEY ? { provider: 'anthropic', apiKey: e.ANTHROPIC_API_KEY, model: e.ANTHROPIC_MODEL || DEFAULT_CLAUDE_MODEL } : null);
  const other = (): AiSettings | null =>
    e.OPENAI_MODEL && (e.OPENAI_API_KEY || e.OPENAI_BASE_URL)
      ? { provider: 'openai-compatible', apiKey: e.OPENAI_API_KEY || '', model: e.OPENAI_MODEL, baseUrl: cleanUrl(e.OPENAI_BASE_URL || OPENAI_URL) }
      : null;
  if (e.AI_PROVIDER === 'openai-compatible') return other();
  if (e.AI_PROVIDER === 'anthropic') return claude();
  return claude() ?? other();
}

export const currentSettings = (): AiSettings | null => store.__dntAi ?? fromEnv();

export const isLoopbackHost = (hostname: string) => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(hostname);

function status() {
  const s = currentSettings();
  let label = '';
  if (s?.provider === 'anthropic') label = 'Claude';
  else if (s) {
    try {
      label = new URL(s.baseUrl!).host;
    } catch {
      label = 'Custom service';
    }
  }
  return { connected: !!s, provider: s?.provider, model: s?.model, label, source: store.__dntAi ? 'app' : s ? 'env' : undefined };
}

/** Checks what was typed. Returns a message to show, or the settings. */
export function readSettings(x: unknown): AiSettings | string {
  const b = (x ?? {}) as Record<string, unknown>;
  const text = (k: string) => (typeof b[k] === 'string' ? (b[k] as string).trim() : '');
  const apiKey = text('apiKey');
  if (/[^\x21-\x7e]/.test(apiKey)) return 'That key has spaces or unusual characters in it. Copy it again.';
  if (b.provider === 'anthropic') return apiKey ? { provider: 'anthropic', apiKey, model: text('model') || DEFAULT_CLAUDE_MODEL } : 'Paste your Claude API key.';
  if (b.provider !== 'openai-compatible') return 'Choose a provider.';
  const baseUrl = cleanUrl(text('baseUrl'));
  const model = text('model');
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return 'Enter the service address, like https://api.openai.com/v1';
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHost(url.hostname))) return 'The address must start with https:// (http:// works only for this computer).';
  if (!model) return 'Enter the model name.';
  return { provider: 'openai-compatible', apiKey, model, baseUrl };
}

/** Asks the service about its models. Uses no tokens, and catches a wrong key, address or model name early. */
async function check(s: AiSettings): Promise<string | null> {
  try {
    if (s.provider === 'anthropic') {
      await new Anthropic({ apiKey: s.apiKey, timeout: 15_000, maxRetries: 0 }).models.retrieve(s.model);
      return null;
    }
    const r = await fetch(`${s.baseUrl}/models`, { headers: s.apiKey ? { authorization: `Bearer ${s.apiKey}` } : {}, signal: AbortSignal.timeout(15_000) });
    if (r.status === 401 || r.status === 403) return 'The service didn’t accept that key.';
    // Not every compatible service lists its models; only a clear answer counts against the name.
    if (!r.ok) return null;
    const list = ((await r.json().catch(() => null)) as { data?: { id?: string }[] } | null)?.data;
    const ids = Array.isArray(list) ? list.map((m) => String(m.id ?? '')) : [];
    if (!ids.length || ids.some((id) => id === s.model || id === `models/${s.model}` || id === `${s.model}:latest`)) return null;
    return `The service has no model called “${s.model}”. It offers, for example: ${ids.slice(0, 5).join(', ')}.`;
  } catch (e) {
    const code = (e as { status?: number })?.status;
    if (code === 401 || code === 403) return 'The service didn’t accept that key.';
    if (code === 404) return `There’s no model called “${s.model}” for that key.`;
    return 'Couldn’t reach the service. Check the address and your connection.';
  }
}

/**
 * GET: what's connected (never the key). POST: connect. DELETE: forget what was typed in the app.
 * `editable` is true only for someone using the app on the same computer that runs it.
 */
export async function handleSettings(req: Request, editable: boolean): Promise<Response> {
  const json = (body: unknown, code = 200) => new Response(JSON.stringify(body), { status: code, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  if (req.method === 'GET') return json({ ...status(), editable });
  if (!editable) return json({ error: 'On a hosted copy, set the key with environment variables on the server.' }, 403);
  if (req.method === 'DELETE') {
    store.__dntAi = null;
    return json({ ...status(), editable });
  }
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  const s = readSettings(await req.json().catch(() => null));
  if (typeof s === 'string') return json({ error: s }, 400);
  const problem = await check(s);
  if (problem) return json({ error: problem }, 400);
  store.__dntAi = s;
  return json({ ...status(), editable });
}
