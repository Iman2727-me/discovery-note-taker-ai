// Bring-your-own-AI: choosing a provider, keeping the key on the server, and refusing strangers.
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { handle } from './analyze';
import { isLocal, sameOrigin, serveApi } from './http';
import { pickJson } from './openaiCompatible';
import { currentSettings, handleSettings, readSettings } from './settings';

const KEY = 'made-up-test-key';
const reply = { questions: [{ q: 'How do bulk orders come in?', label: 'Bulk orders', group: 'Operations', importance: 3 }] };

// A stand-in for any service that speaks the OpenAI format.
let calls: { url: string; auth?: string; body: any }[] = [];
let knowsFormats = true;
const service = createServer(async (req, res) => {
  let body = '';
  for await (const c of req) body += c;
  const seen = { url: req.url ?? '', auth: req.headers.authorization, body: body ? JSON.parse(body) : null };
  calls.push(seen);
  const send = (code: number, x: unknown) => {
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(JSON.stringify(x));
  };
  if (req.headers.authorization !== `Bearer ${KEY}`) return send(401, {});
  if (req.url === '/v1/models') return send(200, { data: [{ id: 'test-model' }] });
  if (seen.body.response_format && !knowsFormats) return send(400, {});
  send(200, { choices: [{ message: { content: `Here you go:\n\`\`\`json\n${JSON.stringify(reply)}\n\`\`\`` } }] });
});
let api: Server;
let hosted: Server;
const port = (s: Server) => (s.address() as AddressInfo).port;
const ENV = ['ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL', 'AI_PROVIDER', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'OPENAI_MODEL'];

beforeAll(async () => {
  api = createServer((q, r) => void serveApi(q, r, true));
  hosted = createServer((q, r) => void serveApi(q, r, false));
  for (const s of [service, api, hosted]) await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
});
afterAll(() => [service, api, hosted].forEach((s) => s.close()));
beforeEach(async () => {
  for (const k of ENV) delete process.env[k];
  calls = [];
  knowsFormats = true;
  await handleSettings(new Request('http://x/', { method: 'DELETE' }), true);
});
afterEach(() => ENV.forEach((k) => delete process.env[k]));

/** A plain HTTP call, so Host and Origin can be set the way a browser (or an attacker) would. */
const ask = (s: Server, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  new Promise<{ status: number; text: string }>((resolve, reject) => {
    const r = request({ port: port(s), host: '127.0.0.1', method, path, headers: { 'content-type': 'application/json', ...headers } }, async (res) => {
      let text = '';
      for await (const c of res) text += c;
      resolve({ status: res.statusCode!, text });
    });
    r.on('error', reject);
    r.end(body ? JSON.stringify(body) : undefined);
  });
const mine = (over: object = {}) => ({ provider: 'openai-compatible', apiKey: KEY, model: 'test-model', baseUrl: `http://127.0.0.1:${port(service)}/v1/`, ...over });
const askQuestions = { mode: 'questions', client: { org: 'Example Co', people: [] }, existing: [] };

describe('connecting an AI in the app', () => {
  it('starts off, connects after checking the key, answers with it, and forgets it', async () => {
    expect(JSON.parse((await ask(api, 'GET', '/api/settings')).text)).toMatchObject({ connected: false, editable: true });
    expect((await ask(api, 'POST', '/api/analyze', askQuestions)).status).toBe(503);

    const on = await ask(api, 'POST', '/api/settings', mine());
    expect(on.status).toBe(200);
    expect(JSON.parse(on.text)).toMatchObject({ connected: true, source: 'app', model: 'test-model' });

    const out = await ask(api, 'POST', '/api/analyze', askQuestions);
    expect(JSON.parse(out.text)).toEqual(reply);
    const sent = calls.at(-1)!;
    expect(sent.url).toBe('/v1/chat/completions');
    expect(sent.body.response_format.json_schema.schema.properties.questions).toBeTruthy();
    expect(sent.body.messages[0].content).toMatch(/prepare for a first conversation/);

    expect(JSON.parse((await ask(api, 'DELETE', '/api/settings')).text).connected).toBe(false);
  });

  it('never sends the key back to the browser', async () => {
    const texts = [(await ask(api, 'POST', '/api/settings', mine())).text, (await ask(api, 'GET', '/api/settings')).text, (await ask(api, 'GET', '/api/analyze')).text];
    for (const t of texts) expect(t).not.toContain(KEY);
  });

  it('says what is wrong with a bad key or model, and stays off', async () => {
    expect((await ask(api, 'POST', '/api/settings', mine({ apiKey: 'wrong' }))).text).toMatch(/didn’t accept that key/);
    expect((await ask(api, 'POST', '/api/settings', mine({ model: 'nope' }))).text).toMatch(/no model called “nope”.*test-model/);
    expect(currentSettings()).toBeNull();
  });

  it('asks again without response_format when a service does not know it', async () => {
    await ask(api, 'POST', '/api/settings', mine());
    knowsFormats = false;
    expect(JSON.parse((await ask(api, 'POST', '/api/analyze', askQuestions)).text)).toEqual(reply);
    expect(calls.at(-1)!.body.response_format).toBeUndefined();
  });

  it('checks what was typed before using it', () => {
    expect(readSettings({ provider: 'anthropic', apiKey: '' })).toMatch(/Paste your Claude API key/);
    expect(readSettings({ provider: 'anthropic', apiKey: 'k' })).toMatchObject({ model: 'claude-opus-5-5' });
    expect(readSettings(mine({ baseUrl: 'http://example.com/v1' }))).toMatch(/https/);
    expect(readSettings(mine({ baseUrl: 'http://localhost:11434/v1', apiKey: '' }))).toMatchObject({ provider: 'openai-compatible' });
    expect(readSettings(mine({ model: '' }))).toMatch(/model name/);
  });
});

describe('settings from the environment', () => {
  it('prefers Claude, and uses another service when told to', () => {
    process.env.ANTHROPIC_API_KEY = KEY;
    process.env.OPENAI_API_KEY = KEY;
    process.env.OPENAI_MODEL = 'test-model';
    expect(currentSettings()).toMatchObject({ provider: 'anthropic', model: 'claude-opus-5-5' });
    process.env.AI_PROVIDER = 'openai-compatible';
    expect(currentSettings()).toMatchObject({ provider: 'openai-compatible', baseUrl: 'https://api.openai.com/v1' });
  });
});

describe('who may use the local server', () => {
  it('refuses other websites and made-up host names', async () => {
    expect((await ask(api, 'POST', '/api/settings', mine(), { origin: 'https://evil.example' })).status).toBe(403);
    expect((await ask(api, 'POST', '/api/analyze', askQuestions, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await ask(api, 'GET', '/api/settings', undefined, { host: 'evil.example' })).status).toBe(403);
    expect(calls).toHaveLength(0);
  });
  it('does not let visitors of a hosted copy change the key or address', async () => {
    const h = { host: 'notes.example' };
    expect(JSON.parse((await ask(hosted, 'GET', '/api/settings', undefined, h)).text)).toMatchObject({ editable: false });
    expect((await ask(hosted, 'POST', '/api/settings', mine(), h)).status).toBe(403);
    expect((await handleSettings(new Request('http://x/', { method: 'DELETE' }), false)).status).toBe(403);
  });
  it('knows this computer from others', () => {
    expect(isLocal('127.0.0.1', 'localhost:5173')).toBe(true);
    expect(isLocal('::1', '[::1]:5173')).toBe(true);
    expect(isLocal('192.168.1.20', 'localhost:5173')).toBe(false);
    expect(sameOrigin({ origin: 'http://localhost:5173', host: 'localhost:5173', site: 'same-origin' })).toBe(true);
    expect(sameOrigin({ origin: 'null', host: 'localhost:5173' })).toBe(false);
  });
});

describe('reading replies', () => {
  it('finds the JSON in a chatty reply and rejects one without any', async () => {
    expect(pickJson('Sure! {"a":1} Hope that helps.')).toEqual({ a: 1 });
    expect(() => pickJson('no')).toThrow();
    expect((await handle(new Request('http://x/', { method: 'PUT' }))).status).toBe(405);
  });
});
