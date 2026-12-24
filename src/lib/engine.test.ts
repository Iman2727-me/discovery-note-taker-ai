import { describe, expect, it } from 'vitest';
import {
  addEntry,
  answer,
  buildPlan,
  classify,
  findAmount,
  isPricing,
  isPromise,
  measureIdeas,
  newSession,
  numbersAreGrounded,
  planToMarkdown,
  suggestions,
  toQuantity,
} from './engine';
import { TEST_CLIENT, TEST_SCRIPT } from './__fixtures__/conversation';
import type { Session } from './types';

const fresh = () => newSession({ org: 'Lee Plumbing', people: [{ name: 'Pat Lee', role: 'Owner' }] });

function playConversation(): Session {
  let s = newSession(TEST_CLIENT);
  for (const line of TEST_SCRIPT) s = addEntry(s, line, { source: 'typed', active: suggestions(s)[0] ?? null });
  return s;
}

describe('classify', () => {
  const cases: [string, string][] = [
    ['New client onboarding takes forever.', 'problem'],
    ['I want our advisors spending their time with clients.', 'goal'],
    ["I've been here nine years.", 'person'],
    ['If we could get onboarding under a week, that would be huge.', 'metric'],
    ['Account opening has to stay inside our custodian’s system.', 'constraint'],
    ['The intake questionnaire is the worst part.', 'scope'],
    ['Clients have told us it feels like starting over.', 'who'],
    ["Let's leave that for later, it's a whole other project.", 'later'],
    ['January is our quietest month.', 'timeline'],
    ["Honestly, I don't know.", 'unknown'],
    ['Nobody has ever tracked that.', 'unknown'],
    ['We have no idea how long it takes.', 'unknown'],
    ['Nice weather today', 'note'],
  ];
  it.each(cases)('%s -> %s', (text, kind) => expect(classify(text)).toBe(kind));
});

describe('numbers', () => {
  it('finds amounts and ranges', () => {
    expect(findAmount('about 21 days from the first meeting')).toBe('about 21 days');
    expect(findAmount('maybe 5 to 10 hours a week')).toBe('5 to 10 hours');
    expect(findAmount('under a week')).toBe('under a week');
  });
  it('converts to a shared unit for bars', () => {
    expect(toQuantity('under a week')).toEqual({ value: 7, unit: 'day' });
    expect(toQuantity('about 21 days')).toEqual({ value: 21, unit: 'day' });
    expect(toQuantity('5 to 10 hours')).toEqual({ value: 7.5, unit: 'hour' });
    expect(toQuantity('soon')).toBeNull();
  });
  it('rejects numbers nobody said', () => {
    const said = 'Right now it is about 21 days. We want it under a week.';
    expect(numbersAreGrounded('21 days', said)).toBe(true);
    expect(numbersAreGrounded('under a week', said)).toBe(true);
    expect(numbersAreGrounded('cut by 60%', said)).toBe(false);
    expect(numbersAreGrounded('3 days', said)).toBe(false);
  });
});

describe('honesty guards', () => {
  it('flags promises', () => {
    expect(isPromise('We guarantee onboarding in 2 days')).toBe(true);
    expect(isPromise('This will save you 20 hours')).toBe(true);
    expect(isPromise('Aim for under a week')).toBe(false);
  });
  it('flags engagement pricing but not client numbers', () => {
    expect(isPricing('Our fee would be $2,000 a month')).toBe(true);
    expect(isPricing('Send them a quote')).toBe(true);
    expect(isPricing('Mistakes cost us about $4,000 last year')).toBe(false);
  });
});

describe('measures', () => {
  it('builds a measure and asks for today first', () => {
    let s = addEntry(fresh(), 'Scheduling takes forever.');
    s = addEntry(s, 'If we could book jobs within 2 days that would be great.');
    expect(s.measures).toHaveLength(1);
    expect(s.measures[0].aim).toBe('within 2 days');
    expect(s.measures[0].today).toBe('');
    const top = suggestions(s)[0];
    expect(top.id).toMatch(/^today:/);
    expect(top.why).toMatch(/I don't know” is a fine answer/);
  });

  it('fills today from a baseline sentence in the same unit', () => {
    let s = addEntry(fresh(), 'If we could book jobs within 2 days that would be great.');
    s = addEntry(s, 'Right now it takes about 6 days, we see it in our scheduling software.');
    expect(s.measures).toHaveLength(1);
    expect(s.measures[0].today).toBe('about 6 days');
    expect(s.measures[0].how).toMatch(/software/);
  });

  it('files an answer to the card into the right field', () => {
    let s = addEntry(fresh(), 'If we could book jobs within 2 days that would be great.');
    const sug = suggestions(s)[0];
    s = answer(s, sug, 'maybe 4 or 5 days');
    expect(s.measures[0].today).toBe('4 or 5 days');
    expect(s.measures[0].estimate).toBe(true);
    expect(s.covered).toContain(sug.id);
  });

  it('flags activity counts as not an outcome', () => {
    const s = addEntry(fresh(), 'I want to see how many people are using the new tool each week.');
    expect(s.measures[0].activity).toBe(true);
    expect(suggestions(s)[0].id).toMatch(/^worth:/);
    expect(buildPlan(s).measures[0].status).toBe('activity');
  });
});

describe("handling I don't know", () => {
  it('marks the field unknown, offers a gentle way to find out, and never makes up a number', () => {
    let s = addEntry(fresh(), 'Office staff spend hours re-entering job notes.');
    s = addEntry(s, 'We want to cut the hours spent on it.');
    const sug = suggestions(s).find((x) => x.target?.field === 'today')!;
    s = addEntry(s, "I really don't know, we've never tracked it.", { active: sug });
    const m = s.measures[0];
    expect(m.unknown).toContain('today');
    expect(m.today).toBe('');
    const next = suggestions(s)[0];
    expect(next.id).toMatch(/^find:/);
    expect(next.q).toMatch(/rough range|two weeks/);
    expect(next.why).toMatch(/fine answer/);
    const plan = buildPlan(s);
    expect(plan.measures[0].today).toBe('Not known yet');
    expect(plan.measures[0].status).toBe('find-out');
    expect(plan.findOut.join(' ')).toMatch(/two weeks/);
    expect(plan.timeline[0].detail.join(' ')).toMatch(/two weeks/);
  });

  it('does not keep asking once the client said they do not know', () => {
    let s = addEntry(fresh(), 'If we could book jobs within 2 days that would be great.');
    s = addEntry(s, 'No idea, honestly.', { active: suggestions(s)[0] });
    expect(suggestions(s).some((x) => x.id.startsWith('today:'))).toBe(false);
  });

  it('records a non-measure unknown as something to find out', () => {
    let s = addEntry(fresh(), 'Billing is a mess.');
    const sug = { id: 'limits', q: 'Is there anything we can’t touch or change?', why: '' };
    s = addEntry(s, "I'm not sure, I'd have to ask our accountant.", { active: sug });
    expect(buildPlan(s).findOut.join(' ')).toMatch(/Find out: Is there anything/);
    expect(s.covered).toContain('limits');
  });
});

describe('a full conversation end to end', () => {
  const s = playConversation();
  const plan = buildPlan(s);

  it('sorts everything said', () => {
    const kinds = s.entries.map((e) => e.kind);
    expect(kinds).toContain('problem');
    expect(kinds).toContain('constraint');
    expect(kinds).toContain('scope');
    expect(kinds).toContain('who');
    expect(kinds).toContain('later');
    expect(kinds).toContain('timeline');
    expect(kinds).toContain('unknown');
    expect(s.person.length).toBe(2);
  });

  it('keeps honest measures', () => {
    const onboarding = s.measures.find((m) => m.aim === 'under a week')!;
    expect(onboarding.today).toBe('about 21 days');
    expect(onboarding.owner).toMatch(/Dana/);
    const hours = s.measures.find((m) => /hours/i.test(m.name))!;
    expect(hours.unknown).toContain('today');
    expect(s.measures.some((m) => m.activity)).toBe(true);
    const pm = plan.measures.find((m) => m.id === onboarding.id)!;
    expect(pm.status).toBe('to-confirm');
    expect(pm.bars).toEqual({ today: 21, aim: 7, unit: 'day' });
  });

  it('never puts personal notes or pricing in the plan', () => {
    const md = planToMarkdown(s);
    expect(md).not.toMatch(/college|nine years/i);
    expect(md).not.toMatch(/\b(price|pricing|fees?|quote)\b/i);
    expect(md).toMatch(/Nothing here is a promise/);
  });

  it('suggests outcome measures from what was described', () => {
    expect(measureIdeas(s).length).toBeGreaterThan(0);
  });
});

import { isOwnQuestion, recapText } from './engine';

describe('next meeting with the same person', () => {
  it('carries personal notes and open questions, and opens with them', () => {
    const s = newSession(TEST_CLIENT, [playConversation()]);
    expect(s.carried?.person.join(' ')).toMatch(/college/);
    expect(s.carried?.findOut.join(' ')).toMatch(/paperwork/);
    const list = suggestions(s);
    expect(list[0].id).toBe('carried');
    expect(list[1].id).toBe('carried-find');
  });
  it('does not carry from a different person', () => {
    const s = newSession({ org: '', people: [{ name: 'Someone Else', role: '' }] }, [playConversation()]);
    expect(s.carried).toBeUndefined();
  });
});

describe('several people, or none', () => {
  it('joins first names, and falls back to "the client"', () => {
    const two = newSession({ org: 'Lee Plumbing', people: [{ name: 'Pat Lee', role: 'Owner' }, { name: 'Sam Ray', role: '' }] });
    expect(recapText(two)).toMatch(/^Hi Pat and Sam,/);
    const none = newSession({ org: '', people: [{ name: '', role: '' }] });
    expect(recapText(none)).toMatch(/^Hi,/);
    expect(buildPlan(none).subhead).toMatch(/with the client\./);
  });
  it('carries notes when any of the same people come back', () => {
    const first = playConversation();
    const s = newSession({ org: '', people: [{ name: 'Dana Fox', role: '' }, { name: 'sarah kim', role: '' }] }, [first]);
    expect(s.carried?.person.join(' ')).toMatch(/college/);
  });
  it('matches on the business when no names are given', () => {
    const s = newSession({ org: 'Example Wealth Partners', people: [] }, [playConversation()]);
    expect(s.carried).toBeDefined();
  });
  it('reads conversations saved before people were a list', () => {
    const old = { ...playConversation(), client: { name: 'Sarah Kim', role: 'Operations Lead', org: 'Example Wealth Partners' } as never };
    const s = newSession({ org: '', people: [{ name: 'Sarah Kim', role: '' }] }, [old]);
    expect(s.carried).toBeDefined();
  });
});

describe('speech filtering', () => {
  it('treats spoken questions as the consultant’s, not client notes', () => {
    expect(isOwnQuestion('so how long does that take today')).toBe(true);
    expect(isOwnQuestion('What would fixed look like?')).toBe(true);
    expect(isOwnQuestion('It takes about three weeks')).toBe(false);
  });
});

describe('follow-up recap', () => {
  it('is honest, modest and free of pricing and personal notes', () => {
    const t = recapText(playConversation());
    expect(t).toMatch(/^Hi Sarah,/);
    expect(t).toMatch(/correct anything I got wrong/);
    expect(t).toMatch(/please check them/);
    expect(t).toMatch(/Still to find out/);
    expect(t).not.toMatch(/college|guarantee|\b(price|fees?|quote)\b/i);
    expect(t.trim().endsWith('[Your name]')).toBe(true);
  });
});

import { addEntry as add2, newSession as ns2, suggestions as sug2, tidy, buildPlan as bp2 } from './engine';

describe('wording and pacing', () => {
  it('does not mark "about 21 days" as an estimate, but does mark "maybe"', () => {
    let s = ns2({ org: '', people: [{ name: 'Pat Lee', role: '' }] });
    s = add2(s, 'We want to get turnaround under 5 days.');
    s = add2(s, 'Right now turnaround is about 12 days.');
    expect(s.measures[0].today).toMatch(/12 days/);
    expect(s.measures[0].estimate).toBe(false);
    let t = ns2({ org: '', people: [{ name: 'Pat Lee', role: '' }] });
    t = add2(t, 'We want to get turnaround under 5 days.');
    t = add2(t, 'Right now turnaround is maybe 12 days.');
    expect(t.measures[0].estimate).toBe(true);
  });

  it('tidies the client’s words for the plan without changing their meaning', () => {
    expect(tidy('Honestly, I want our advisors spending time with clients.')).toBe('Our advisors spending time with clients');
    expect(tidy('The client portal is a whole other project, let’s leave that for later.'.replace('’', "'"))).toBe('The client portal');
  });

  it('turns a stated goal into a question about what they would notice', () => {
    let s = ns2({ org: '', people: [{ name: 'Pat Lee', role: '' }] });
    s = add2(s, 'Scheduling jobs takes forever.');
    s = add2(s, 'We want our crews spending less time waiting on the office.');
    expect(sug2(s)[0].q).toMatch(/what would Pat notice first/);
  });

  it('lets a question that keeps going unanswered move to the back', () => {
    let s = ns2({ org: '', people: [{ name: 'Pat Lee', role: '' }] });
    s = add2(s, 'We want to book every job within 2 days.');
    const first = sug2(s)[0].id;
    expect(first).toMatch(/^today:/);
    for (const l of ['Our trucks are old.', 'We have six crews.', 'The office is downtown.', 'Spring is busy.']) s = add2(s, l);
    expect(sug2(s)[0].id).not.toBe(first);
    expect(s.skipped).toContain(first);
  });

  it('keeps a month capitalised on the plan', () => {
    let s = ns2({ org: '', people: [{ name: 'Pat Lee', role: '' }] });
    s = add2(s, 'January is our quietest month to try something.');
    const p = bp2(s);
    expect(JSON.stringify(p.timeline)).toMatch(/January/);
  });
});
