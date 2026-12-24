// The AI side of the app, shared by the dev server, the Node server and the Netlify Function.
// Five jobs, chosen by `mode` in the request body:
//   - "analyze" (default): tidy notes, sharpen measures, suggest what to explore next
//   - "answers": read the live transcript and answer the prep questions (kept small so it's fast)
//   - "plan": write the plan from the whole conversation
//   - "project": turn the owner's choices into one project
//   - "questions": suggest prep questions for a company from the consultant's research
// Which AI answers, and with whose key, comes from settings.ts. The key never goes to the browser.
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod/v4';
import { callCompatible } from './openaiCompatible';
import { currentSettings, type AiSettings } from './settings';

const KINDS = ['problem', 'goal', 'metric', 'constraint', 'scope', 'later', 'timeline', 'who', 'person', 'unknown', 'note'] as const;

export const AnalyzeOutput = z.object({
  entries: z.array(z.object({ id: z.string(), kind: z.enum(KINDS), short: z.string() })),
  measures: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      today: z.string(),
      aim: z.string(),
      how: z.string(),
      owner: z.string(),
      activity: z.boolean(),
    }),
  ),
  suggestions: z.array(z.object({ q: z.string(), why: z.string() })),
  headline: z.string(),
});
export type AnalyzeOutput = z.infer<typeof AnalyzeOutput>;

export const QUESTION_GROUPS = ['Discovery', 'Operations', 'Data & systems', 'Metric discovery', 'Fit & decision'] as const;

export const AnswersOutput = z.object({
  answers: z.array(z.object({ id: z.string(), answer: z.string(), quotes: z.array(z.string()), complete: z.boolean(), missing: z.string() })),
  /** Open questions whose importance should change now (3 must ask, 2 good to ask, 1 if there's time). */
  priorities: z.array(z.object({ id: z.string(), importance: z.number() })),
  /** New questions the conversation raised. */
  add: z.array(z.object({ q: z.string(), label: z.string(), group: z.enum(QUESTION_GROUPS), importance: z.number(), why: z.string() })),
  /** Open questions the conversation made moot. */
  drop: z.array(z.object({ id: z.string(), why: z.string() })),
});
export type AnswersOutput = z.infer<typeof AnswersOutput>;

const MetricSchema = z.object({ name: z.string(), baseline: z.string(), target: z.string(), how: z.string() });

export const PlanOutput = z.object({
  headline: z.string(),
  summary: z.string(),
  today: z.array(z.string()),
  goals: z.array(z.string()),
  who: z.array(z.string()),
  findOut: z.array(z.string()),
  opportunities: z.array(z.object({ area: z.enum(['Operations', 'Business intelligence']), title: z.string(), detail: z.string(), impact: z.number() })),
  constraints: z.array(z.string()),
  metrics: z.array(MetricSchema),
  decisions: z.array(
    z.object({
      id: z.string(),
      question: z.string(),
      why: z.string(),
      options: z.array(z.object({ id: z.string(), label: z.string(), detail: z.string() })),
    }),
  ),
});
export type PlanOutput = z.infer<typeof PlanOutput>;

export const ProjectOutput = z.object({
  name: z.string(),
  goal: z.string(),
  scopeIn: z.array(z.string()),
  scopeOut: z.array(z.string()),
  stages: z.array(z.object({ name: z.string(), notes: z.array(z.string()) })),
  metrics: z.array(MetricSchema),
  constraints: z.array(z.string()),
});
export type ProjectOutput = z.infer<typeof ProjectOutput>;

export const QuestionsOutput = z.object({ questions: z.array(z.object({ q: z.string(), label: z.string(), group: z.enum(QUESTION_GROUPS), importance: z.number() })) });
export type QuestionsOutput = z.infer<typeof QuestionsOutput>;

type ClientInfo = { org: string; people: { name: string; role: string }[]; background?: string };

export interface AnalyzeInput {
  mode?: 'analyze';
  client: ClientInfo;
  entries: { id: string; kind: string; text: string; about?: string }[];
  measures: { id: string; name: string; today: string; aim: string; how: string; owner: string; unknown: string[]; activity: boolean }[];
  current?: string;
}
export interface AnswersInput {
  mode: 'answers';
  client: ClientInfo;
  questions: { id: string; q: string; answer: string; importance?: number; state?: 'open' | 'answered' | 'partly answered' | 'set aside'; missing?: string; kept?: boolean }[];
  transcript: string[];
  /** Set when the consultant only has a few minutes; priorities should be stricter. */
  minutes?: number;
}
export interface PlanInput {
  mode: 'plan';
  client: ClientInfo;
  questions: { q: string; answer: string }[];
  measures: { name: string; today: string; aim: string }[];
  transcript: string[];
}
export interface ProjectInput {
  mode: 'project';
  client: ClientInfo;
  questions: { q: string; answer: string }[];
  transcript: string[];
  opportunities: { area: string; title: string; detail: string }[];
  /** The decisions and the option chosen for each. */
  choices: { question: string; chosen: string; detail: string }[];
}
export interface QuestionsInput {
  mode: 'questions';
  client: ClientInfo;
  existing: string[];
}

const ANALYZE_SYSTEM = `You help an AI consultant during a live first conversation with a business owner or manager. The screen sits beside the consultant during the talk; the client may see it. Your job is to help the consultant understand the client's problem and agree on honest ways to tell whether a project worked.

Hard rules:
- client.background is the consultant's own research from before the meeting. Use it only to make questions more relevant. It is not something the client said: never copy numbers or facts from it into entries, measures or the headline.
- Never invent numbers. Every figure you write must come from something the client said. If a value isn't known, leave the field as an empty string.
- "I don't know" is a useful answer. Never pressure for a guess. Suggest gentle alternatives: a range they're comfortable with, who would know, or measuring it for a couple of weeks before building.
- Prefer outcome measures (time, hours, rework, missed items, how clients feel) over activity counts (logins, usage, messages sent). Set activity=true for activity counts.
- No pricing, fees, quotes or budgets for the engagement. No promises, guarantees or predicted savings.
- No sales-process language and no stages. Suggestions are natural, curious questions about the client's problem, built from what they actually said, for any industry.

Return:
- entries: for each entry id given, the best kind and a short plan-ready phrase (under 12 words) in plain words that keeps the client's meaning. Kinds: problem (what's in the way), goal (what they want), metric (a measure or number), constraint (ground rule, off limits), scope (what to fix first), later (explicitly saved for later), timeline (timing), who (who it affects), person (personal, about the client as a person; never business), unknown (they don't know something), note.
- measures: for each measure id given, a clear name (under 7 words, e.g. "Days from first meeting to funded account"), and today/aim/how/owner only as stated by the client (copy their figure, e.g. "about 21 days"), else "".
- suggestions: up to 3 questions worth exploring next, most useful first. q under 16 words; why under 30 words, referring to what was said. Skip anything already covered. Focus first on gaps that would make a measure meaningless (no starting number, no way to count it, nobody owns it, or it's an activity count).
- headline: the client's main aim as a plain plan headline, under 12 words, no numbers unless the client said them, no promises.`;

const ANSWERS_SYSTEM = `You are a meeting note-taker for a consultant in a live client conversation. You get the consultant's prep questions and the live speech-to-text transcript so far. The transcript has no speaker labels and may contain recognition errors; the consultant's own questions are in it too.

How to find answers:
- Read the whole transcript and think about what it tells you, not just the lines right after a question. Answers rarely come neatly: people answer questions nobody has asked yet, answer in passing while telling a story, or come back to correct themselves. Anything said by anyone in the conversation counts.
- For every question, go through the entire transcript and collect every fragment that bears on it, wherever it was said and whatever was being discussed at the time. Then combine those fragments into one answer. Often no single remark answers a question, but two or three remarks from different parts of the conversation do together (for example, who handles an order mentioned early on, and how long it takes mentioned much later). Treat that as an answer.
- Reason from what was said when the connection is clear (if they say all their systems are separate and they copy numbers between them by hand, that answers whether their tools talk to each other). Don't stretch beyond what was said.
- A question is answered when the conversation gives a reasonable, substantive answer to it, even if the question itself was never asked out loud. Don't wait for the exact wording.
- Ignore small talk, filler, and false starts.

For each question that has been answered so far, return:
- id: the question's id
- answer: a clear, professional summary of the answer, in your own words, as you'd write it in meeting notes for a client file. One or two complete sentences, under 45 words. Don't quote or paste speech; restate it so it reads well on its own. Fix obvious speech-recognition mistakes. When several tools, products or items were mentioned, summarize what they have in common and name only the ones that matter to the point. Keep real figures and names exactly as said. If they said they don't know, say so, plus who or what they said would know.
- quotes: the exact phrases from the transcript the answer is built from, one per fragment, in the order they were said. Short: just the words that matter.
- complete: true when the question is fully answered; false when only part of it is (for example, they said what happens but not how long it takes).
- missing: when complete is false, the follow-up the consultant should ask out loud to get the rest: one short, natural question under 14 words that asks only for the part not yet covered (like "How far ahead do you plan each week?"). Don't repeat the missing part in the answer itself. When complete is true, an empty string.

Rules:
- Use only the transcript. Never use the background research or guess. No figure may appear in an answer unless it was said.
- Skip questions that haven't been answered. Skip anything about pricing or fees for the consultant's work.
- A question already has an answer: return it again only if the transcript adds to it or corrects it, with the full updated answer.

Keeping the question list current:
The prep questions were written before the meeting. Adjust them to what the conversation has shown, so the consultant asks what matters most next. Each question has an importance (3 must ask, 2 good to ask, 1 if there's time) and a state.
- priorities: for open questions whose importance should change because of what was said, the id and the new importance. Raise a question when the client brought up the problem it gets at; lower it when the conversation showed it matters less here. Leave out questions whose importance is right already. Return an empty list when nothing changed.
- add: at most 2 new questions, only when the client raised something important that no existing question covers (a problem, a system, a person or a number worth pinning down). q is plain, open and under 20 words; label is 1 to 3 words; group is one of the categories; importance 1 to 3; why is one short sentence pointing to what was said. Never reword an existing question. Usually return an empty list.
- drop: open questions the conversation made moot (for example, one about a system they said they don't use), each with a one-sentence why. Never drop a question marked kept, an answered one, or one that simply hasn't come up yet. Usually return an empty list.
- If minutes is given, the consultant only has that long. Be strict: keep importance 3 for the few questions that matter most for finding where help would pay off.`;

/**
 * Writing rules for the plan, project, answer and question prompts.
 * Never applied to transcript text or quotes: those stay word for word.
 */
export const HUMAN_STYLE = `
How to write (every sentence must add a fact the reader doesn't already have; write like a person, not a chatbot):
- State points directly. No "not X but Y", "not just X, it's Y", or "X rather than Y" contrasts unless both halves carry information.
- No closing lines that restate the point, no dramatic fragments, no sayings ("at its core", "the real question", "what really matters").
- No run-ups ("Here's the thing", "Let's look at") and no arguing with objections nobody raised ("To be clear", "This isn't about").
- Don't group things in threes for rhythm; list only as many items as there really are. Vary sentence openings and length.
- Never use em dashes or en dashes (— or –) or " -- ". Use a comma, period, colon or parentheses instead.
- Use plain verbs: "is", "are", "has", not "serves as", "stands as", "boasts", "features", "represents".
- Avoid these words: additionally, align with, crucial, delve, enhance, foster, garner, highlight, interplay, intricate, key (as an adjective), landscape, leverage, meticulous, pivotal, robust, seamless, showcase, streamline, testament, underscore, valuable, vibrant, unlock, empower, transformative.
- No inflated significance ("a pivotal moment", "plays a key role", "sets the stage for", "the future looks bright") and no sales language.
- No "-ing" riders tacked on for depth ("..., highlighting the need for", "..., ensuring that").
- Say how things are connected instead of "associated with" or "linked to" when what was said makes it clear.
- Don't stack hedges ("could potentially"). One qualifier only when it's real.
- Plain text only: no bold, no emojis, no arrows, no title case.
- No chatbot wrappers ("I hope this helps", "Great question", "Let me know").`;

const PLAN_SYSTEM = `You prepare the plan an AI consultant walks a business owner through at the end of a first conversation. You get the conversation transcript and the answers to the consultant's prep questions.

The page is for the business owner, not the consultant. It shows where help would pay off most, in operations (how work, orders, inventory and people's time move through the business) and/or business intelligence (what they can see in their numbers and decide from data), and the decisions the owner needs to make before a project takes shape. Nothing is decided yet, so don't assume a first step.

Write like a senior consultant: clear, specific, plain English, professional. Restate what was said in well-formed sentences or short phrases; never paste raw speech, filler, or long lists of tool or product names (summarize them and name a tool only when it matters).

Return:
- headline: the owner's main aim, under 12 words, no promises.
- summary: two or three sentences on where the business is and where help would matter most.
- opportunities: 2 to 4 places help would pay off most, most valuable first. area is "Operations" or "Business intelligence"; title under 7 words; detail is one sentence on why, grounded in what was said; impact is 3 (high), 2 (medium) or 1 (lower), judged from how much it came up and what it costs them.
- decisions: 2 to 4 choices the owner needs to make to shape a project, in the order they'd naturally be made (for example which problem to tackle first, how much to change existing tools versus building alongside them, who would use it day to day, how wide to start). Each has a short id, a question under 14 words, why (one sentence on why it matters), and 2 or 3 options, each with a short id, a label under 6 words and a one-sentence detail on what choosing it means. Options must be real alternatives grounded in what was said. No timing, dates or durations.
- metrics: 2 to 5 numbers that would show whether a project worked. baseline and target only if the client said them, else "". how: where or how it would be counted, from what was said, else "".
- constraints: things that can't change or must be respected.
- today: up to 5 lines on how things work today and what gets in the way (for the consultant's notes).
- goals: up to 4 lines on what they want to be different.
- who: up to 3 lines on who it affects.
- findOut: up to 5 things still unknown.

Rules:
- Use only what was said. No figure may appear unless it was said. Leave a list empty rather than invent.
- No time estimates, dates, durations or schedules anywhere.
- No pricing, fees, quotes or budgets for the consultant's work. No promises, guarantees or predicted savings.
- Nothing personal about the people (family, health, history).`;

const PROJECT_SYSTEM = `You turn a business owner's choices into one clear project, for an AI consultant to show them. You get the conversation transcript, the answers to the consultant's prep questions, where help would pay off most, and the option the owner chose for each decision.

Frame it as a project the owner would recognize: what it sets out to do, what's in and out of scope, the stages of work, how success would be measured, and the constraints it respects. Follow the chosen options faithfully; anything the options rule out goes in scopeOut.

Return:
- name: a project name under 6 words.
- goal: one sentence on what the project sets out to achieve for them.
- scopeIn: 3 to 6 short lines on what the project covers.
- scopeOut: 2 to 4 short lines on what it deliberately leaves out. Just name what's out; don't say it will come later or in another phase.
- stages: 3 to 5 stages of work in order (for example Understand, Design, Build, Try, Review). Each has a short name and 2 to 5 notes: short, concrete pieces of work for a whiteboard, each under 12 words, specific to this business.
- metrics: 2 to 4 numbers that would show it worked. baseline and target only if the client said them, else "". how: where it would be counted.
- constraints: things the project must respect.

Rules:
- Use only what was said. No figure may appear unless it was said.
- No time estimates, dates, durations or schedules anywhere, and no talk of later phases or follow-on projects; nothing beyond this project has been agreed.
- No pricing, fees or budgets. No promises or predicted savings.
- Plain, professional English; no raw speech; don't list tool names unless they matter.`;

const QUESTIONS_SYSTEM = `You help an AI consultant prepare for a first conversation with a business. Write the questions the consultant wants answered by the end of the meeting, using the background research to make them specific to this business.

The goal of the meeting is to find where help would pay off most: in operations (how orders, jobs, inventory and people's time move through the business; manual work, re-keying, chasing, delays) and/or in business intelligence (what they can and can't see in their numbers, how long reports take, decisions made on gut feel, data spread across tools that don't talk to each other).

Rules:
- 12 to 16 questions, in a natural order for a conversation: what they want to be different, how work moves today, where time is lost, tools and data, what they can see and decide from their numbers, what they measure, constraints, who decides, timing.
- Cover both operations and business intelligence, weighted toward whichever the research suggests matters more for this business.
- Each question (q) plain, open and under 20 words. One idea per question. No yes/no questions.
- Give each a label: a short name of 1 to 3 words to show at a glance, like "Online orders", "Sell-outs", "Weekly numbers".
- Give each a group: "Discovery" (goals and what's hardest), "Operations" (how work moves), "Data & systems" (tools, data, decisions), "Metric discovery" (the numbers that would show a baseline and whether a change worked: volumes, hours, times, rates), or "Fit & decision" (constraints, who decides, timing). Include at least three Metric discovery questions.
- Don't ask what the research already settles; ask to confirm only where it matters.
- No pricing, budgets or fees. No promises. No sales language.
- Don't repeat questions already on the list (given as existing).
- Give each an importance: 3 for the handful that must be answered even in a short meeting, 2 for good to ask, 1 for if there's time. About a third should be 3.`;

const ANSWERS_STYLE = `${HUMAN_STYLE}
- These writing rules apply to "answer", new questions and every "why". "quotes" are copied exactly from the transcript, word for word, never reworded.`;

/** Backstop for the no-dash rule: swap em/en dashes and " -- " for commas (en dash between numbers becomes a hyphen). */
export function undash(s: string): string {
  return s
    .replace(/(\d)\s*[–—]\s*(\d)/g, '$1-$2')
    .replace(/\s*(?:[—–]|\s--\s)\s*/g, ', ')
    .replace(/,\s*([.,;:!?)])/g, '$1')
    .replace(/^,\s*/, '');
}

/** Applies undash to every string in a value, except under the keys given (e.g. verbatim quotes). */
export function undashAll<T>(value: T, skip: string[] = []): T {
  if (typeof value === 'string') return undash(value) as T;
  if (Array.isArray(value)) return value.map((v) => undashAll(v, skip)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, skip.includes(k) ? v : undashAll(v, skip)])) as T;
  }
  return value;
}

const fast = () => (process.env.ANTHROPIC_SPEED === 'fast' ? { speed: 'fast' as const } : {});

type Content = Anthropic.Beta.BetaContentBlockParam[];

type Effort = 'low' | 'medium' | 'high';

async function call<T extends z.ZodType>(ai: AiSettings, system: string, input: unknown, schema: T, maxTokens: number, effort: Effort = 'low'): Promise<z.infer<T>> {
  const content: Content = typeof input === 'string' || Array.isArray(input) ? (input as Content) : [{ type: 'text', text: JSON.stringify(input) }];
  if (ai.provider === 'openai-compatible') {
    const text = content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
    return callCompatible(ai, system, text, schema);
  }
  const client = new Anthropic({ apiKey: ai.apiKey, timeout: effort === 'low' ? 25_000 : 60_000, maxRetries: 1 });
  const response = await client.beta.messages.parse({
    model: ai.model,
    max_tokens: maxTokens,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    // Live calls mark their own cache points (see answerQuestions); the others cache automatically.
    ...(Array.isArray(input) ? {} : { cache_control: { type: 'ephemeral' as const } }),
    system,
    output_config: { effort, format: betaZodOutputFormat(schema) },
    ...fast(),
    messages: [{ role: 'user', content }],
  });
  if (response.stop_reason === 'refusal' || !response.parsed_output) throw new Error('no-output');
  return response.parsed_output as z.infer<T>;
}

export async function analyze(input: AnalyzeInput, ai = currentSettings()): Promise<AnalyzeOutput> {
  if (!ai) throw new Error('no-key');
  return undashAll(await call(ai, ANALYZE_SYSTEM + HUMAN_STYLE, input, AnalyzeOutput, 4000), ['id', 'kind']);
}

/** Transcript lines per block. Finished blocks never change, so they can be cached between live updates. */
const CHUNK = 40;

/**
 * The transcript goes first in fixed-size blocks, with a cache point on the last finished block,
 * so each live update only pays for (and waits on) the newest lines. Questions and their current
 * answers change often, so they go last.
 */
export function answersContent(input: Pick<AnswersInput, 'questions' | 'transcript' | 'minutes'>): Content {
  const blocks: Content = [];
  for (let i = 0; i < input.transcript.length; i += CHUNK) blocks.push({ type: 'text', text: input.transcript.slice(i, i + CHUNK).join('\n') });
  const finished = Math.floor(input.transcript.length / CHUNK);
  if (finished > 0) {
    const b = blocks[finished - 1] as Anthropic.Beta.BetaTextBlockParam;
    blocks[finished - 1] = { ...b, cache_control: { type: 'ephemeral' } };
  }
  const m = Math.round(Number(input.minutes));
  const minutes = m > 0 && m < 600 ? `\nminutes: the consultant has about ${m} minutes for this meeting.` : '';
  return [{ type: 'text', text: 'Transcript so far:' }, ...blocks, { type: 'text', text: `Questions:\n${JSON.stringify(input.questions)}${minutes}` }];
}

export async function answerQuestions(input: AnswersInput, ai = currentSettings()): Promise<AnswersOutput> {
  if (!ai) throw new Error('no-key');
  // Medium effort: enough thinking to connect answers spread across the conversation, still quick.
  const out = await call(ai, ANSWERS_SYSTEM + ANSWERS_STYLE, answersContent(input), AnswersOutput, 8000, 'medium');
  return undashAll(out, ['id', 'quotes', 'group']);
}

export async function suggestQuestions(input: QuestionsInput, ai = currentSettings()): Promise<QuestionsOutput> {
  if (!ai) throw new Error('no-key');
  return undashAll(await call(ai, QUESTIONS_SYSTEM + HUMAN_STYLE, input, QuestionsOutput, 3000), ['group']);
}

export async function writeProject(input: ProjectInput, ai = currentSettings()): Promise<ProjectOutput> {
  if (!ai) throw new Error('no-key');
  const content = answersContent({ questions: [], transcript: input.transcript }).slice(0, -1);
  content.push({
    type: 'text',
    text: `Client: ${JSON.stringify(input.client)}\nAnswers to prep questions:\n${JSON.stringify(input.questions)}\nWhere help would pay off most:\n${JSON.stringify(input.opportunities)}\nThe owner's choices:\n${JSON.stringify(input.choices)}`,
  });
  return undashAll(await call(ai, PROJECT_SYSTEM + HUMAN_STYLE, content, ProjectOutput, 12000, 'medium'));
}

export async function writePlan(input: PlanInput, ai = currentSettings()): Promise<PlanOutput> {
  if (!ai) throw new Error('no-key');
  const content = answersContent({ questions: [], transcript: input.transcript }).slice(0, -1);
  content.push({ type: 'text', text: `Client: ${JSON.stringify(input.client)}
Answers to prep questions:
${JSON.stringify(input.questions)}
Measures discussed:
${JSON.stringify(input.measures)}` });
  return undashAll(await call(ai, PLAN_SYSTEM + HUMAN_STYLE, content, PlanOutput, 12000, 'medium'), ['id', 'area']);
}

/** Plain Web-standard handler: works in Netlify Functions, our Node server and the Vite dev server. */
export async function handle(req: Request): Promise<Response> {
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  if (req.method === 'GET') return json({ ok: true, smart: !!currentSettings() });
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  if (!currentSettings()) return json({ error: 'no-key' }, 503);
  let input: AnalyzeInput | AnswersInput | QuestionsInput | PlanInput | ProjectInput;
  try {
    input = (await req.json()) as AnalyzeInput | AnswersInput | QuestionsInput | PlanInput | ProjectInput;
    if (!input || typeof input !== 'object' || !input.client) throw new Error('bad');
    if (input.mode === 'answers' && (!Array.isArray(input.questions) || !Array.isArray(input.transcript) || input.questions.length > 60 || input.transcript.length > 4000)) throw new Error('bad');
    if (input.mode === 'questions' && !Array.isArray(input.existing)) throw new Error('bad');
    if (input.mode === 'project' && (!Array.isArray(input.choices) || !Array.isArray(input.transcript) || input.transcript.length > 8000)) throw new Error('bad');
    if (input.mode === 'plan' && (!Array.isArray(input.questions) || !Array.isArray(input.transcript) || input.transcript.length > 8000)) throw new Error('bad');
    if ((!input.mode || input.mode === 'analyze') && (!Array.isArray((input as AnalyzeInput).entries) || (input as AnalyzeInput).entries.length > 400)) throw new Error('bad');
  } catch {
    return json({ error: 'bad-request' }, 400);
  }
  try {
    if (input.mode === 'answers') return json(await answerQuestions(input));
    if (input.mode === 'questions') return json(await suggestQuestions(input));
    if (input.mode === 'plan') return json(await writePlan(input));
    if (input.mode === 'project') return json(await writeProject(input));
    return json(await analyze(input));
  } catch (e) {
    console.error('analyze failed', e instanceof Error ? e.message : 'unknown');
    return json({ error: 'upstream' }, 502);
  }
}
