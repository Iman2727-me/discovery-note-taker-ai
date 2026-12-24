import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { answersContent, handle, undash } from './analyze';

// A stand-in for the Claude API so the request shape and parsing are tested without a key or cost.
let seen: any = null;
let reply: any;
const analyzeReply = {
  entries: [{ id: 'e1', kind: 'problem', short: 'Scheduling is slow' }],
  measures: [],
  suggestions: [{ q: 'What happens when a callback gets missed?', why: 'They said callbacks get lost.' }],
  headline: 'Book jobs without losing callbacks',
};
reply = analyzeReply;
const mock = createServer(async (req, res) => {
  let body = '';
  for await (const c of req) body += c;
  seen = { url: req.url, headers: req.headers, body: JSON.parse(body) };
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: JSON.stringify(reply) }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 } }));
});

beforeAll(async () => {
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', r));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(mock.address() as AddressInfo).port}`;
  process.env.ANTHROPIC_API_KEY = 'test-key';
});
afterAll(() => {
  mock.close();
  delete process.env.ANTHROPIC_API_KEY;
});

describe('/api/analyze', () => {
  it('reports AI help on when a key is set', async () => {
    const r = await handle(new Request('http://x/api/analyze'));
    expect(await r.json()).toEqual({ ok: true, smart: true });
  });
  it('calls Claude with the right settings and returns parsed output', async () => {
    const r = await handle(
      new Request('http://x/api/analyze', {
        method: 'POST',
        body: JSON.stringify({ client: { org: '', people: [{ name: 'Pat', role: '' }] }, entries: [{ id: 'e1', kind: 'problem', text: 'Scheduling takes forever' }], measures: [] }),
      }),
    );
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual(reply);
    expect(seen.body.model).toBe('claude-opus-5-5');
    expect(seen.body.output_config.effort).toBe('low');
    expect(seen.body.output_config.format.type).toBe('json_schema');
    expect(seen.body.fallbacks).toBe('default');
    expect(seen.headers['anthropic-beta']).toContain('server-side-fallback-2026-07-01');
    expect(seen.body.system).toMatch(/Never invent numbers/);
  });
  it('answers prep questions from the transcript, quickly and cached', async () => {
    reply = { answers: [{ id: 'q1', answer: 'Two or three days.', quotes: ['two or three days'], complete: true, missing: '' }], priorities: [{ id: 'q2', importance: 3 }], add: [], drop: [] };
    const r = await handle(
      new Request('http://x/api/analyze', {
        method: 'POST',
        body: JSON.stringify({
          mode: 'answers',
          client: { org: 'Example Meat Market', people: [] },
          questions: [{ id: 'q1', q: 'How long does shipping take?', answer: '' }],
          transcript: ['How long does shipping take?', 'Usually two or three days.'],
          minutes: 10,
        }),
      }),
    );
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual(reply);
    expect(seen.body.system).toMatch(/meeting note-taker/);
    expect(seen.body.output_config.effort).toBe('medium');
    const content = seen.body.messages[0].content;
    expect(content[1].text).toBe('How long does shipping take?\nUsually two or three days.');
    expect(content.at(-1).text).toMatch(/^Questions:/);
    expect(content.at(-1).text).toMatch(/about 10 minutes/);
    expect(seen.body.system).toMatch(/Keeping the question list current/);
    reply = analyzeReply;
  });
  it('caches finished transcript blocks so live updates stay quick', () => {
    const transcript = Array.from({ length: 95 }, (_, i) => `line ${i}`);
    const content = answersContent({ questions: [], transcript }) as { text: string; cache_control?: unknown }[];
    // 95 lines -> blocks of 40, 40, 15; the cache point sits on the last finished block.
    expect(content).toHaveLength(5);
    expect(content[2].cache_control).toEqual({ type: 'ephemeral' });
    expect(content[1].cache_control).toBeUndefined();
    expect(content[3].cache_control).toBeUndefined();
    // Earlier blocks are byte-for-byte the same as more lines arrive.
    const later = answersContent({ questions: [{ id: 'q', q: 'x', answer: 'y' }], transcript: [...transcript, 'line 95'] });
    expect(later[1]).toEqual(content[1]);
  });
  it('writes the plan from the whole conversation, thinking a bit more', async () => {
    reply = {
      headline: 'H',
      summary: 'S',
      today: [],
      goals: [],
      who: [],
      findOut: [],
      opportunities: [{ area: 'Operations', title: 'Faster shipping', detail: 'D', impact: 3 }],
      constraints: [],
      metrics: [],
      decisions: [{ id: 'd1', question: 'Which first?', why: 'W', options: [{ id: 'a', label: 'A', detail: '' }, { id: 'b', label: 'B', detail: '' }] }],
    };
    const r = await handle(
      new Request('http://x/api/analyze', {
        method: 'POST',
        body: JSON.stringify({
          mode: 'plan',
          client: { org: 'Example Meat Market', people: [] },
          questions: [{ q: 'How long does shipping take?', answer: 'Two to three days.' }],
          measures: [],
          transcript: ['Usually two or three days.'],
        }),
      }),
    );
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual(reply);
    expect(seen.body.system).toMatch(/decisions the owner needs to make/);
    expect(seen.body.system).toMatch(/No time estimates/);
    expect(seen.body.output_config.effort).toBe('medium');
    const content = seen.body.messages[0].content;
    expect(content[1].text).toBe('Usually two or three days.');
    expect(content.at(-1).text).toMatch(/Answers to prep questions/);
    reply = analyzeReply;
  });
  it('builds a project from the owner\'s choices', async () => {
    reply = { name: 'P', goal: 'G', scopeIn: ['a'], scopeOut: ['b'], stages: [{ name: 'Understand', notes: ['n'] }], metrics: [], constraints: [] };
    const r = await handle(
      new Request('http://x/api/analyze', {
        method: 'POST',
        body: JSON.stringify({
          mode: 'project',
          client: { org: 'Example Meat Market', people: [] },
          questions: [],
          transcript: ['Usually two or three days.'],
          opportunities: [{ area: 'Operations', title: 'Faster shipping', detail: 'D' }],
          choices: [{ question: 'Which first?', chosen: 'Shipping', detail: '' }],
        }),
      }),
    );
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual(reply);
    expect(seen.body.system).toMatch(/Frame it as a project/);
    expect(seen.body.messages[0].content.at(-1).text).toMatch(/The owner's choices:[\s\S]*Shipping/);
    reply = analyzeReply;
  });
  it('suggests prep questions from research', async () => {
    reply = { questions: [{ q: 'How do bulk orders come in?', label: 'Bulk orders', group: 'Operations', importance: 3 }] };
    const r = await handle(
      new Request('http://x/api/analyze', {
        method: 'POST',
        body: JSON.stringify({ mode: 'questions', client: { org: 'Example Meat Market', people: [], background: 'Five stores and an online shop.' }, existing: [] }),
      }),
    );
    expect(await r.json()).toEqual(reply);
    expect(seen.body.system).toMatch(/prepare for a first conversation/);
    reply = analyzeReply;
  });
  it('gives every prompt the plain-writing rules, including the live notes', async () => {
    const bodies: Record<string, any> = {};
    const cases: [string, any, any][] = [
      ['plan', { measures: [], questions: [], transcript: ['x'] }, { headline: 'H', summary: 'S', today: [], goals: [], who: [], findOut: [], opportunities: [], constraints: [], metrics: [], decisions: [] }],
      ['project', { questions: [], transcript: ['x'], opportunities: [], choices: [] }, { name: 'P', goal: 'G', scopeIn: [], scopeOut: [], stages: [], metrics: [], constraints: [] }],
      ['answers', { questions: [], transcript: ['x'] }, { answers: [], priorities: [], add: [], drop: [] }],
      ['questions', { existing: [] }, { questions: [] }],
      ['analyze', { entries: [], measures: [] }, analyzeReply],
    ];
    for (const [mode, extra, r] of cases) {
      reply = r;
      await handle(new Request('http://x/api/analyze', { method: 'POST', body: JSON.stringify({ mode, client: { org: 'O', people: [] }, ...extra }) }));
      bodies[mode] = seen.body;
    }
    for (const m of ['plan', 'project', 'answers', 'questions', 'analyze']) expect(bodies[m].system).toMatch(/Never use em dashes/);
    expect(bodies.answers.system).toMatch(/"quotes" are copied exactly from the transcript/);
    reply = analyzeReply;
  });
  it('strips dashes from written answers but keeps quotes and the transcript word for word', async () => {
    reply = { answers: [{ id: 'q1', answer: 'Orders arrive by email — then get re-keyed, about 10–15 a day.', quotes: ['by email — then'], complete: true, missing: '' }], priorities: [], add: [{ q: 'Who re-keys the orders?', label: 'Re-keying', group: 'Data & systems', importance: 3, why: 'They re-key orders — by hand.' }], drop: [] };
    const r = await handle(
      new Request('http://x/api/analyze', {
        method: 'POST',
        body: JSON.stringify({ mode: 'answers', client: { org: 'O', people: [] }, questions: [{ id: 'q1', q: 'How do orders arrive?', answer: '' }], transcript: ['by email — then we type them in'] }),
      }),
    );
    const out = await r.json();
    expect(out.answers[0].answer).toBe('Orders arrive by email, then get re-keyed, about 10-15 a day.');
    expect(out.answers[0].quotes).toEqual(['by email — then']);
    expect(out.add[0].why).toBe('They re-key orders, by hand.');
    expect(out.add[0].group).toBe('Data & systems');
    expect(seen.body.messages[0].content[1].text).toBe('by email — then we type them in');
    reply = analyzeReply;
  });
  it('undash handles the common dash shapes', () => {
    expect(undash('Fast -- and cheap')).toBe('Fast, and cheap');
    expect(undash('Ends here —.')).toBe('Ends here.');
    expect(undash('re-keying and --flags stay')).toBe('re-keying and --flags stay');
  });
  it('rejects bad input', async () => {
    const r = await handle(new Request('http://x/api/analyze', { method: 'POST', body: 'nope' }));
    expect(r.status).toBe(400);
  });
});
