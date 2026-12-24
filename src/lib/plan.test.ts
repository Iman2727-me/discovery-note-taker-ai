import { describe, expect, it } from 'vitest';
import { checkPlan, checkProject } from './ai';
import { buildPlan, newSession, planToMarkdown, summaryToMarkdown } from './engine';
import type { AiPlan } from './types';

export const written = {
  headline: 'Keep inventory in step across every channel',
  summary: 'The market sells through five stores, online, bulk and wholesale. Keeping stock in step is the biggest weekly headache, and profit by channel is hard to see.',
  today: ['Inventory is tracked separately for each channel'],
  goals: ['Know what is in stock everywhere without calling around'],
  who: ['Store managers and the wholesale team'],
  findOut: ['How many hours a week go to reconciling stock'],
  opportunities: [
    { area: 'Business intelligence' as const, title: 'Profit by channel', detail: 'They can’t see which channel earns the most without a manual pull.', impact: 2 },
    { area: 'Operations' as const, title: 'One view of inventory', detail: 'Stock is counted separately by each channel, so sell-outs are found late.', impact: 3 },
  ],
  constraints: ['Shopify stays as the online store'],
  metrics: [{ name: 'Hours on the Monday numbers', baseline: 'most of Monday', target: '', how: 'the Monday Excel sheet' }],
  decisions: [
    {
      id: 'focus',
      question: 'Which problem should a project tackle first?',
      why: 'Both came up; starting with one keeps it manageable.',
      options: [
        { id: 'inv', label: 'Inventory across channels', detail: 'One view of stock in every store and online.' },
        { id: 'profit', label: 'Profit by store', detail: 'See which locations make money.' },
      ],
    },
    {
      id: 'tools',
      question: 'Work inside current tools or alongside them?',
      why: 'Shopify stays, so this shapes the approach.',
      options: [
        { id: 'inside', label: 'Inside current tools', detail: 'Connect what they already use.' },
        { id: 'along', label: 'A new view alongside', detail: 'A separate dashboard fed by their tools.' },
      ],
    },
  ],
};
const heard = 'We sell through five stores and online. The Monday numbers take most of Monday.';

describe("Claude's plan", () => {
  it('drops figures nobody said, pricing, promises, and timing in decision options', () => {
    const p = checkPlan(
      {
        ...written,
        today: [...written.today, 'Stockouts cost about $40,000 a year'],
        goals: [...written.goals, 'We guarantee a 50% cut in stockouts'],
        metrics: [{ name: 'Stockouts', baseline: '12 a week', target: '2 a week', how: '' }],
        decisions: [
          { ...written.decisions[0], options: [...written.decisions[0].options, { id: 'fast', label: 'Start within 2 weeks', detail: 'Quick start.' }] },
          { id: 'one', question: 'Only one option left?', why: '', options: [{ id: 'a', label: 'Start in Q1', detail: '' }, { id: 'b', label: 'Only this', detail: '' }] },
        ],
      },
      heard,
    );
    expect(p.today).toEqual(written.today);
    expect(p.goals).toEqual(written.goals);
    // Unsaid baselines and targets are left blank ("to measure", "to agree"), not invented.
    expect(p.metrics).toEqual([{ name: 'Stockouts', baseline: '', target: '', how: '' }]);
    // The timing option is dropped; a decision left with one option is dropped.
    expect(p.decisions).toHaveLength(1);
    expect(p.decisions[0].options.map((o) => o.id)).toEqual(['inv', 'profit']);
  });

  it('leads with where help pays off most, most valuable first, then decisions', () => {
    const s = { ...newSession({ org: 'Example Meat Market', people: [] }, [], ['What tools do you use?']), aiPlan: written as AiPlan, transcript: ['…'] };
    const plan = buildPlan(s);
    expect(plan.headline).toBe(written.headline);
    expect(plan.opportunities.map((o) => o.title)).toEqual(['One view of inventory', 'Profit by channel']);
    expect(plan.decisions).toHaveLength(2);
    expect(plan.rules.map((r) => r.text)).toEqual(['Shopify stays as the online store']);
    expect(plan.findOut).toContain('Ask: What tools do you use?');

    const md = planToMarkdown({ ...s, choices: { focus: 'inv' } });
    expect(md).toMatch(/## Where help would pay off most\n- \*\*One view of inventory\*\* \(Operations, High impact\)/);
    expect(md).toMatch(/- \[x\] Inventory across channels/);
    expect(md).toMatch(/- \[ \] Profit by store/);
    expect(md).toMatch(/## Constraints/);
    // Nothing assumes a first version or what comes later, and the consultant's notes stay out.
    expect(md).not.toMatch(/first version|Saved for later|Next steps|Where things are today|Who it helps/i);
    expect(md.indexOf('Where help would pay off most')).toBeLessThan(md.indexOf('## Decisions'));

    const notes = summaryToMarkdown(s);
    expect(notes).toMatch(/## Where things are today/);
    expect(notes).toMatch(/## Who it helps/);
  });
});

describe('projects', () => {
  const out = {
    name: 'One view of inventory',
    goal: 'Give every store and the website one shared view of stock.',
    scopeIn: ['Store and online stock counts'],
    scopeOut: ['Profit by store'],
    stages: [
      { name: 'Understand', notes: ['Walk through the Monday sheet', 'Done within 2 weeks'] },
      { name: 'Build', notes: ['Combine store counts into one view'] },
    ],
    metrics: [{ name: 'Hours on the Monday numbers', baseline: 'most of Monday', target: 'an hour', how: '' }],
    constraints: ['Shopify stays'],
  };

  it('becomes a project with sticky notes and no timing, keeping the choices it came from', () => {
    const p = checkProject(out, heard, { focus: 'inv', tools: 'along' });
    expect(p.name).toBe('One view of inventory');
    expect(p.stages.map((st) => st.notes.map((n) => n.text))).toEqual([['Walk through the Monday sheet'], ['Combine store counts into one view']]);
    expect(p.metrics[0].target).toBe('an hour');
    expect(p.choices).toEqual({ focus: 'inv', tools: 'along' });
  });

  it('shows up in the plan text with scope, stages, metrics and constraints', () => {
    const project = checkProject(out, heard, { focus: 'inv' });
    const s = { ...newSession({ org: 'Example Meat Market', people: [] }), aiPlan: written as AiPlan, projects: [project] };
    const md = planToMarkdown(s);
    expect(md).toMatch(/## Project: One view of inventory/);
    expect(md).toMatch(/- In: Store and online stock counts/);
    expect(md).toMatch(/- Out: Profit by store/);
    expect(md).toMatch(/1\. \*\*Understand\*\*\n {3}- Walk through the Monday sheet/);
    expect(md).toMatch(/\*\*Hours on the Monday numbers\*\*: today most of Monday; target an hour/);
  });
});
