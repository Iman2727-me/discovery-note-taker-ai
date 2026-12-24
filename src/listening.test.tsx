// @vitest-environment jsdom
// Listening end to end with a stand-in microphone: speech fills the prep questions in the background.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mic = vi.hoisted(() => ({ hear: (_t: string) => {}, listening: false }));
vi.mock('./useSpeech', () => ({
  speechSupported: () => true,
  useSpeech: (onFinal: (t: string) => void) => {
    mic.hear = onFinal;
    return {
      listening: mic.listening,
      interim: '',
      error: '',
      start: () => {
        mic.listening = true;
      },
      stop: () => {
        mic.listening = false;
      },
    };
  },
}));

import App from './App';
import { prepTestCompany } from './lib/__fixtures__/company';

const say = async (t: string) => {
  await act(async () => mic.hear(t));
};
const openSample = () => {
  fireEvent.click(screen.getByRole('button', { name: /Example Meat Market/ }));
  fireEvent.click(screen.getByText('Start the conversation'));
};
/** Question cards show their short name; the answer shows under it once there is one. */
const cardFor = (label: string) => within(document.querySelector('.qpanel') as HTMLElement).getByText(label).closest('li')!;
const answerTo = (label: string) => cardFor(label).querySelector('.qans')?.textContent ?? null;

beforeEach(() => {
  localStorage.clear();
  prepTestCompany();
  mic.listening = false;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('listening without Claude', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not found', { status: 404 })));
  });

  it('fills a question from the answer that follows it, and keeps the transcript', async () => {
    render(<App />);
    openSample();
    expect(screen.getByTestId('q-progress').textContent).toMatch(/^0 of 9/);

    await say('So how do online orders get from the website to the customer, and how long does it take?');
    // The card for the question just asked is highlighted while the answer comes in.
    expect(document.querySelector('.qcard.asked')!.textContent).toMatch(/Online orders/);
    await say('We pack everything on Mondays and it usually lands in two or three days.');

    expect(cardFor('Online orders').className).toMatch(/answered/);
    expect(answerTo('Online orders')).toMatch(/two or three days/);
    expect(screen.getByTestId('q-progress').textContent).toMatch(/^1 of 9/);

    // Everything heard is kept with the conversation for later.
    const [id] = JSON.parse(localStorage.getItem('dnt-session-ids')!);
    expect(JSON.parse(localStorage.getItem(`dnt-session-${id}`)!).transcript).toHaveLength(2);

    // The answer shows on the plan; questions nobody got to are still to find out.
    fireEvent.click(screen.getByRole('tab', { name: 'Plan' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Summary' }));
    const plan = document.querySelector('.summary')!.textContent!;
    expect(plan).toMatch(/What we learned/);
    expect(plan).toMatch(/two or three days/);
    expect(plan).toMatch(/Ask: What tools and systems/);
  });

  it('lets the consultant correct an answer, and keeps the correction', async () => {
    render(<App />);
    openSample();
    await say('How often do items sell out, and how do you find out?');
    await say('Ribeyes sell out most weeks.');
    // Clicking a card shows the full question and lets you fix the answer.
    fireEvent.click(within(cardFor('Sell-outs')).getByRole('button', { name: /Sell-outs/ }));
    expect(cardFor('Sell-outs').textContent).toMatch(/How often do items sell out, and how do you find out\?/);
    fireEvent.click(screen.getByText('Edit'));
    fireEvent.change(screen.getByLabelText(/Answer to: How often/), { target: { value: 'Ribeyes and briskets sell out most weeks.' } });
    fireEvent.click(screen.getByText('Save'));
    await say('Filets sell out sometimes too.');
    expect(answerTo('Sell-outs')).toBe('Ribeyes and briskets sell out most weeks.');
  });
});

describe('with Claude: restated answers and a written plan', () => {
  it('leaves answers to Claude, which can answer a question nobody asked out loud, and writes the plan', async () => {
    vi.useFakeTimers();
    const projectAsks: any[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (!init || init.method !== 'POST') return new Response(JSON.stringify({ ok: true, smart: true }));
        const body = JSON.parse(String(init.body));
        if (body.mode === 'answers') {
          const q = body.questions.find((x: any) => /sell out/.test(x.q));
          const tools = body.questions.find((x: any) => /tools and systems/.test(x.q));
          return new Response(
            JSON.stringify({
              answers: [
                { id: q.id, answer: 'Popular cuts such as ribeyes sell out most weeks; staff usually learn about it from customers.', quotes: ['by Thursday the ribeyes are gone', 'a customer is the one who tells us'], complete: true },
                { id: tools.id, answer: 'Stores track stock on their own. Whether their systems connect wasn’t covered.', quotes: ['by Thursday the ribeyes are gone'], complete: false, missing: 'Do the stores’ systems talk to each other?' },
              ],
            }),
          );
        }
        if (body.mode === 'plan')
          return new Response(
            JSON.stringify({
              headline: 'Catch sell-outs before customers do',
              summary: 'Popular cuts sell out often and the team hears about it late.',
              today: ['Sell-outs are noticed by customers first'],
              goals: [],
              who: [],
              findOut: [],
              opportunities: [
                { area: 'Business intelligence', title: 'Sell-out trends', detail: 'Nobody can see which cuts run out most.', impact: 2 },
                { area: 'Operations', title: 'Early sell-out alerts', detail: 'Stock is checked by hand, so gaps show up late.', impact: 3 },
              ],
              constraints: ['Shopify stays'],
              metrics: [{ name: 'Sell-outs found by customers', baseline: '', target: '', how: 'store logs' }],
              decisions: [
                {
                  id: 'focus',
                  question: 'Which should come first?',
                  why: 'Both came up.',
                  options: [
                    { id: 'alerts', label: 'Early alerts', detail: 'Hear about low stock first.' },
                    { id: 'trends', label: 'Sell-out trends', detail: 'See patterns over time.' },
                  ],
                },
              ],
            }),
          );
        if (body.mode === 'project') {
          projectAsks.push(body.choices);
          const alerts = body.choices[0].chosen === 'Early alerts';
          return new Response(
            JSON.stringify({
              name: alerts ? 'Early sell-out alerts' : 'Sell-out trends',
              goal: 'Let stores hear about low stock before customers do.',
              scopeIn: ['Low-stock flags for each store'],
              scopeOut: ['Profit reporting'],
              stages: [
                { name: 'Understand', notes: ['Shadow a store count'] },
                { name: 'Build', notes: ['Flag cuts running low'] },
              ],
              metrics: [{ name: 'Sell-outs found by customers', baseline: '', target: '', how: 'store logs' }],
              constraints: ['Shopify stays'],
            }),
          );
        }
        return new Response(JSON.stringify({ entries: [], measures: [], suggestions: [], headline: '' }));
      }),
    );
    render(<App />);
    await act(async () => {});
    openSample();
    // Said in passing, without the question being asked.
    await say('Half the time by Thursday the ribeyes are gone and a customer is the one who tells us.');
    expect(cardFor('Sell-outs').className).not.toMatch(/answered/);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(answerTo('Sell-outs')).toBe('Popular cuts such as ribeyes sell out most weeks; staff usually learn about it from customers.');
    // Opening the card shows the separate remarks the answer was pieced together from.
    fireEvent.click(within(cardFor('Sell-outs')).getByRole('button', { name: /Sell-outs/ }));
    expect(cardFor('Sell-outs').textContent).toMatch(/Pieced together from.*by Thursday the ribeyes are gone.*a customer is the one who tells us/);
    // A question only partly answered is flagged, and doesn't count as answered yet.
    expect(cardFor('Tools and systems').className).toMatch(/partial/);
    expect(cardFor('Tools and systems').textContent).toMatch(/Partly answered/);
    expect(cardFor('Tools and systems').textContent).toMatch(/Still ask.*Do the stores’ systems talk to each other?/);
    expect(screen.getByTestId('q-progress').textContent).toMatch(/^1 of 9 answered · 1 partly/);

    fireEvent.click(screen.getByRole('tab', { name: 'Plan' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    const plan = document.querySelector('.plan')!;
    expect(plan.textContent).toMatch(/Catch sell-outs before customers do/);
    // Where help would pay off most comes first, highest impact first.
    expect(plan.querySelector('.pl-sec h3')!.textContent).toBe('Where help would pay off most');
    expect(Array.from(plan.querySelectorAll('.opp-title')).map((x) => x.textContent)).toEqual(['Early sell-out alerts', 'Sell-out trends']);
    expect(plan.textContent).not.toMatch(/Next steps|This week/);

    // Choose an option, build a project, and see it as a whiteboard with a dashboard.
    fireEvent.click(screen.getByRole('radio', { name: /Early alerts/ }));
    expect(screen.getByText('1 of 1 decided')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByText('Build a project from these choices'));
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(projectAsks[0]).toEqual([{ question: 'Which should come first?', chosen: 'Early alerts', detail: 'Hear about low stock first.' }]);
    expect((screen.getByLabelText('Project name') as HTMLInputElement).value).toBe('Early sell-out alerts');
    const board = document.querySelector('.board')!;
    expect(Array.from(board.querySelectorAll('.lane-head input')).map((x) => (x as HTMLInputElement).value)).toEqual(['Understand', 'Build']);
    expect(board.textContent).toMatch(/Shadow a store count/);
    expect(document.querySelector('.dash')!.textContent).toMatch(/Sell-outs found by customers.*To measure.*To agree/);
    expect(document.querySelector('.scope2')!.textContent).toMatch(/Low-stock flags for each store.*Profit reporting/);

    // Sticky notes can be moved between stages and edited.
    fireEvent.click(screen.getByRole('button', { name: 'Move “Shadow a store count” to the next stage' }));
    expect(board.querySelectorAll('.lane')[1].textContent).toMatch(/Shadow a store count/);
    fireEvent.click(screen.getByText('Shadow a store count'));
    fireEvent.change(screen.getByLabelText('Edit note'), { target: { value: 'Shadow two store counts' } });
    fireEvent.keyDown(screen.getByLabelText('Edit note'), { key: 'Enter' });
    expect(board.textContent).toMatch(/Shadow two store counts/);

    // A different choice makes a second project; both stay as tabs.
    fireEvent.click(screen.getByRole('radio', { name: /Sell-out trends/ }));
    await act(async () => {
      fireEvent.click(screen.getByText('Build a project from these choices'));
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(screen.getAllByRole('tab', { name: /Sell-out|Early/ }).map((t) => t.textContent)).toEqual(['Early sell-out alerts', 'Sell-out trends']);
    fireEvent.click(screen.getByRole('tab', { name: 'Early sell-out alerts' }));
    expect(document.querySelector('.board')!.textContent).toMatch(/Shadow two store counts/);
    // The transcript stays exactly as heard.
    fireEvent.click(screen.getByRole('tab', { name: 'Conversation' }));
    expect(document.querySelector('.transcript ol')!.textContent).toBe('Half the time by Thursday the ribeyes are gone and a customer is the one who tells us.');
  });
});

describe('listening with Claude', () => {
  it('asks Claude after each phrase and shows its answers', async () => {
    vi.useFakeTimers();
    const calls: any[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (!init || init.method !== 'POST') return new Response(JSON.stringify({ ok: true, smart: true }));
        const body = JSON.parse(String(init.body));
        calls.push(body);
        if (body.mode !== 'answers') return new Response(JSON.stringify({ entries: [], measures: [], suggestions: [], headline: '' }));
        const q = body.questions.find((x: any) => /tools and systems/.test(x.q));
        return new Response(JSON.stringify({ answers: [{ id: q.id, answer: 'Shopify for the store and a monday.com form for wholesale.', quote: 'monday.com form' }] }));
      }),
    );
    render(<App />);
    await act(async () => {});
    openSample();
    await say('We use Shopify, and wholesale comes in on a monday.com form.');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    const answers = calls.filter((c) => c.mode === 'answers');
    expect(answers).toHaveLength(1);
    expect(answers[0].transcript).toEqual(['We use Shopify, and wholesale comes in on a monday.com form.']);
    expect(answerTo('Tools and systems')).toBe('Shopify for the store and a monday.com form for wholesale.');
    fireEvent.click(within(cardFor('Tools and systems')).getByRole('button', { name: /Tools and systems/ }));
    expect(screen.getByText('AI summary')).toBeTruthy();
  });
});

describe('a question list that follows the conversation', () => {
  it('shows each full question on its card without a click', () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not found', { status: 404 })));
    render(<App />);
    openSample();
    expect(cardFor('Sell-outs').textContent).toMatch(/How often do items sell out, and how do you find out\?/);
    expect(cardFor('Goal for next year').textContent).toMatch(/Must ask/);
  });

  it('quick meeting shows only the most important questions that fit the minutes', () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not found', { status: 404 })));
    render(<App />);
    openSample();
    fireEvent.click(screen.getByLabelText('Quick meeting'));
    fireEvent.change(screen.getByLabelText('Minutes you have'), { target: { value: '9' } });
    const labels = Array.from(document.querySelectorAll('.qpanel .qc-label')).map((x) => x.textContent);
    expect(labels).toEqual(['Goal for next year', 'Hardest to run smoothly', 'Inventory across channels']);
    fireEvent.change(screen.getByLabelText('Minutes you have'), { target: { value: '4' } });
    expect(document.querySelectorAll('.qpanel .qcard')).toHaveLength(1);
    fireEvent.click(screen.getByLabelText('Quick meeting'));
    expect(document.querySelectorAll('.qpanel .qcard')).toHaveLength(9);
  });

  it('lets Claude add, move and set aside questions, and the consultant restore one', async () => {
    vi.useFakeTimers();
    let sent: any;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (!init || init.method !== 'POST') return new Response(JSON.stringify({ ok: true, smart: true }));
        const body = JSON.parse(String(init.body));
        if (body.mode !== 'answers') return new Response(JSON.stringify({ entries: [], measures: [], suggestions: [], headline: '' }));
        sent = body;
        const find = (re: RegExp) => body.questions.find((x: any) => re.test(x.q)).id;
        return new Response(
          JSON.stringify({
            answers: [],
            priorities: [{ id: find(/sell out/), importance: 3 }],
            add: [{ q: 'Who answers the wholesale emails each day?', label: 'Wholesale inbox', group: 'Operations', importance: 3, why: 'Wholesale orders come in by email.' }],
            drop: [{ id: find(/process each week/), why: 'A partner plans processing for them.' }],
          }),
        );
      }),
    );
    render(<App />);
    await act(async () => {});
    openSample();
    await say('Wholesale orders come in by email and a partner plans our processing.');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(sent.questions[0]).toMatchObject({ importance: 3, state: 'open' });
    expect(cardFor('Wholesale inbox').textContent).toMatch(/New/);
    expect(cardFor('Sell-outs').textContent).toMatch(/Must ask/);
    expect(document.querySelector('.qpanel')!.textContent).toMatch(/Set aside \(1\)/);
    fireEvent.click(screen.getByText('Restore'));
    expect(document.querySelector('.qpanel')!.textContent).not.toMatch(/Set aside \(/);
    expect(cardFor('Processing plan')).toBeTruthy();
  });
});
