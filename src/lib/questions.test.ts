import { describe, expect, it } from 'vitest';
import { buildPlan, newSession, planToMarkdown, summaryToMarkdown } from './engine';
import { TEST_COMPANY } from './__fixtures__/company';
import { byImportance, hearQuestions, makeQuestions, mergeAgenda, mergeAiAnswers, overlap, questionsFor, quickPick, setAnswer } from './questions';
import type { Question } from './types';

const QS = [
  'How do online orders get from the website to the customer’s door, and how long does it take?',
  'What tools and systems do you use today, beyond Shopify?',
  'How often do items sell out, and how do you find out?',
];

/** Plays heard lines through the matcher, like the live transcript does. */
function hear(lines: string[], qs: Question[] = makeQuestions(QS)) {
  let asked: string | undefined;
  for (const l of lines) ({ questions: qs, askedQ: asked } = hearQuestions(qs, asked, l));
  return { qs, asked };
}

describe('matching speech to prep questions', () => {
  it('files what follows a prep question under that question', () => {
    const { qs } = hear(['So how do online orders get to the customer, and how long does that take?', 'We pack on Mondays and it usually arrives in two or three days.']);
    expect(qs[0].status).toBe('answered');
    expect(qs[0].answer).toMatch(/two or three days/);
    expect(qs[0].by).toBe('rules');
    expect(qs[1].status).toBe('open');
  });

  it('keeps adding to the asked question until another one is asked', () => {
    const { qs } = hear([
      'What tools and systems do you use today besides Shopify?',
      'We run everything through Shopify for the website.',
      'Wholesale orders come in on a monday.com form.',
      'How often do items sell out?',
      'Ribeyes sell out most weeks.',
    ]);
    expect(qs[1].answer).toMatch(/Shopify/);
    expect(qs[1].answer).toMatch(/monday\.com/);
    expect(qs[2].answer).toMatch(/Ribeyes sell out/);
    expect(qs[2].answer).not.toMatch(/Shopify/);
  });

  it('fills another open question when a statement clearly covers it', () => {
    const { qs } = hear(['Honestly items sell out all the time and we find out from customers.']);
    expect(qs[2].status).toBe('answered');
    expect(qs[0].status).toBe('open');
  });

  it('ignores small talk and pricing talk', () => {
    const { qs } = hear(['Nice weather today.', 'Your fee would be about $2,000 a month.']);
    expect(qs.every((q) => q.status === 'open')).toBe(true);
  });

  it('never changes an answer the consultant typed', () => {
    const base = makeQuestions(QS);
    const edited = setAnswer(base, base[0].id, 'About three days, per Casey.');
    expect(edited[0].by).toBe('you');
    const after = hear(['How do online orders get to the customer and how long does it take?', 'Usually a week.'], edited).qs;
    expect(after[0].answer).toBe('About three days, per Casey.');
    const ai = mergeAiAnswers(after, [{ id: base[0].id, answer: 'A week', quote: 'Usually a week' }], 'Usually a week.');
    expect(ai[0].answer).toBe('About three days, per Casey.');
    // Clearing a typed answer reopens the question.
    expect(setAnswer(edited, base[0].id, '')[0]).toMatchObject({ status: 'open', answer: '' });
  });

  it('scores overlap by meaning words, not filler', () => {
    expect(overlap('What tools and systems do you use?', 'we use a few tools and two systems').score).toBe(1);
    expect(overlap('What tools do you use?', 'what do you think').shared).toBe(0);
  });
});

describe('Claude answers', () => {
  it('fills answers grounded in what was said and keeps the quote', () => {
    const qs = makeQuestions(QS);
    const heard = 'We pack on Mondays.\nIt usually arrives in two or three days.';
    const out = mergeAiAnswers(qs, [{ id: qs[0].id, answer: 'Packed Mondays; arrives in two or three days.', quote: 'arrives in two or three days' }], heard);
    expect(out[0]).toMatchObject({ status: 'answered', by: 'claude' });
    expect(out[0].quotes).toEqual(['arrives in two or three days']);
  });

  it('keeps every piece an answer was combined from, and marks partial answers', () => {
    const qs = makeQuestions(QS);
    const heard = 'Casey packs the online orders.\nWe talked about the stores for a while.\nOh and shipping is usually two or three days.';
    const out = mergeAiAnswers(
      qs,
      [
        { id: qs[0].id, answer: 'Casey packs online orders, which usually arrive in two or three days.', quotes: ['Casey packs the online orders', 'shipping is usually two or three days', 'a phrase nobody said'], complete: true },
        { id: qs[2].id, answer: 'Items do sell out; how often wasn’t covered.', quotes: [], complete: false },
      ],
      heard,
    );
    expect(out[0].quotes).toEqual(['Casey packs the online orders', 'shipping is usually two or three days']);
    expect(out[0].partial).toBe(false);
    expect(out[2]).toMatchObject({ status: 'answered', partial: true });
    // Typing an answer yourself makes it complete.
    expect(setAnswer(out, qs[2].id, 'Weekly, mostly ribeyes.')[2].partial).toBe(false);
  });

  it('keeps the follow-up to ask for a partial answer, and drops it once answered by hand', () => {
    const qs = makeQuestions(QS);
    const out = mergeAiAnswers(qs, [{ id: qs[0].id, answer: 'Orders come in by email.', complete: false, missing: 'How long until it ships?' }], 'Orders come in by email.');
    expect(out[0].partial).toBe(true);
    expect(out[0].missing).toBe('How long until it ships?');
    const full = mergeAiAnswers(out, [{ id: qs[0].id, answer: 'By email; ships in a day.', complete: true, missing: '' }], 'Orders come in by email. It ships in a day.');
    expect(full[0].missing).toBeUndefined();
    expect(setAnswer(out, qs[0].id, 'By email.')[0].missing).toBeUndefined();
  });

  it('rejects numbers nobody said and pricing', () => {
    const qs = makeQuestions(QS);
    const out = mergeAiAnswers(
      qs,
      [
        { id: qs[0].id, answer: 'Ships in 48 hours', quote: '' },
        { id: qs[1].id, answer: 'They would pay a $500 fee', quote: '' },
      ],
      'We ship pretty fast.',
    );
    expect(out[0].status).toBe('open');
    expect(out[1].status).toBe('open');
  });
});

describe('questions in the session and plan', () => {
  it('starts a session with the prepped questions, all open', () => {
    const s = newSession({ org: 'Lee Plumbing', people: [] }, [], TEST_COMPANY.questions);
    expect(s.questions).toHaveLength(TEST_COMPANY.questions.length);
    expect(s.questions!.every((q) => q.status === 'open')).toBe(true);
    expect(buildPlan(s).findOut).toHaveLength(0);
  });

  it('puts answers under what we learned, and unanswered questions under still to find out', () => {
    const s0 = newSession({ org: 'Lee Plumbing', people: [] }, [], ['What tools do you use?', 'Who would use a new tool?']);
    const s = { ...s0, questions: setAnswer(s0.questions!, s0.questions![0].id, 'ServiceTitan and a whiteboard.'), transcript: ['…'] };
    const plan = buildPlan(s);
    expect(plan.learned).toEqual([{ q: 'What tools do you use?', a: 'ServiceTitan and a whiteboard.' }]);
    expect(plan.findOut).toContain('Ask: Who would use a new tool?');
    expect(summaryToMarkdown(s)).toMatch(/## What we learned/);
    expect(planToMarkdown(s)).not.toMatch(/What we learned/);
  });
});

describe('keeping the question list current', () => {
  const base = () =>
    makeQuestions([
      { q: 'What would you most like to be different a year from now?', label: 'Goal', importance: 3 },
      { q: 'How do online orders get to the customer?', label: 'Online orders' },
      { q: 'What tools and systems do you use today?', label: 'Tools', importance: 1 },
      { q: 'How many hours a week go into reports?', label: 'Report hours', importance: 1 },
    ]);

  it('picks the most important open questions that fit the minutes', () => {
    const qs = base();
    expect(quickPick(qs, 6).map((q) => q.label)).toEqual(['Goal', 'Online orders']);
    expect(quickPick(qs, 2).map((q) => q.label)).toEqual(['Goal']);
    const answered = setAnswer(qs, qs[0].id, 'Less time on reports.');
    expect(quickPick(answered, 6).map((q) => q.label)).toEqual(['Online orders', 'Tools']);
    expect(questionsFor(30)).toBe(10);
  });

  it('lets Claude re-prioritize, add and set aside, within limits', () => {
    const qs = base().map((q, i) => (i === 0 ? { ...q, kept: true } : q));
    const [goal, orders, tools, reports] = qs;
    const out = mergeAgenda(
      qs,
      {
        priorities: [
          { id: tools.id, importance: 3 },
          { id: orders.id, importance: 1 },
        ],
        add: [
          { q: 'Who keys wholesale orders into the spreadsheet?', label: 'Wholesale entry', group: 'Operations', importance: 3, why: 'They said wholesale orders are typed in by hand.' },
          { q: 'What tools and systems do you use?', label: 'Tools again', group: 'Data & systems', importance: 2, why: 'Duplicate.' },
          { q: 'Do you spend 40 hours on this?', label: 'Hours', group: 'Metric discovery', importance: 2, why: 'Made-up number.' },
        ],
        drop: [
          { id: reports.id, why: 'They have no reports yet.' },
          { id: goal.id, why: 'Should not drop a kept one.' },
        ],
      },
      'wholesale orders are typed in by hand',
    );
    const find = (l: string) => out.find((q) => q.label === l);
    expect(find('Tools')).toMatchObject({ importance: 3, moved: 'up' });
    expect(find('Online orders')).toMatchObject({ importance: 1, moved: 'down' });
    expect(find('Wholesale entry')).toMatchObject({ importance: 3, group: 'Operations', added: 'They said wholesale orders are typed in by hand.' });
    expect(find('Tools again')).toBeUndefined();
    expect(find('Hours')).toBeUndefined();
    expect(find('Report hours')!.setAside).toBe('They have no reports yet.');
    expect(byImportance(out).map((q) => q.label)).toEqual(['Goal', 'Tools', 'Wholesale entry', 'Online orders']);
  });

  it('leaves alone what the consultant decided', () => {
    const qs = base().map((q, i) => (i === 1 ? { ...q, kept: true } : q));
    const answered = setAnswer(qs, qs[2].id, 'Shopify and a spreadsheet.');
    const out = mergeAgenda(answered, { priorities: [{ id: qs[1].id, importance: 1 }], drop: [{ id: qs[1].id, why: 'x' }, { id: qs[2].id, why: 'x' }] }, '');
    expect(out[1].importance).toBeUndefined();
    expect(out[1].setAside).toBeUndefined();
    expect(out[2].setAside).toBeUndefined();
  });
});
