// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { prepTestCompany } from './lib/__fixtures__/company';
import { TEST_CLIENT, TEST_SCRIPT } from './lib/__fixtures__/conversation';

beforeEach(() => {
  localStorage.clear();
  // No server in tests: AI help reports off and the rules run.
  vi.stubGlobal('fetch', vi.fn(async () => new Response('not found', { status: 404 })));
  vi.useFakeTimers();
});
const leaveIfAsked = () => {
  const b = screen.queryByText('Leave without downloading');
  if (b) fireEvent.click(b);
};
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const q = () => screen.getByTestId('next-q').textContent ?? '';
const addCompany = () => fireEvent.click(screen.getAllByText('+ Add a company')[0]);

describe('a full conversation, start to plan', () => {
  it('takes typed notes, adapts suggestions and builds an honest plan', async () => {
    render(<App />);
    addCompany();
    fireEvent.change(screen.getByLabelText('Business'), { target: { value: TEST_CLIENT.org } });
    fireEvent.change(screen.getByLabelText('Person 1 name'), { target: { value: TEST_CLIENT.people[0].name } });
    fireEvent.change(screen.getByLabelText('Person 1 role'), { target: { value: TEST_CLIENT.people[0].role } });
    fireEvent.click(screen.getByText('Start the conversation'));
    expect(screen.getByText(new RegExp(`With ${TEST_CLIENT.people[0].name}`))).toBeTruthy();
    const first = q();

    const note = screen.getByLabelText('Quick note');
    const seen = new Set<string>([first]);
    for (const line of TEST_SCRIPT) {
      await act(async () => {
        fireEvent.change(note, { target: { value: line } });
        fireEvent.submit(note.closest('form')!);
      });
      seen.add(q());
    }
    // The card changed as the conversation moved.
    expect(seen.size).toBeGreaterThan(3);
    // Every line was sorted.
    expect(document.querySelectorAll('.feed li').length).toBe(TEST_SCRIPT.length);
    // Personal notes on the side card.
    expect(document.querySelector('aside')!.textContent).toMatch(/starts college next fall/);
    // Activity count is called out.
    expect(screen.getAllByText('Activity, not an outcome').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('tab', { name: 'Plan' }));
    const plan = document.querySelector('.plan') as HTMLElement;
    const text = plan.textContent ?? '';
    // The numbers heard show on the dashboard: today and target, or what's still to measure.
    const tiles = Array.from(plan.querySelectorAll('.metric')).map((m) => m.textContent);
    expect(tiles.some((t) => /about 21 days.*under a week/.test(t!))).toBe(true);
    expect(tiles.some((t) => /To measure/.test(t!))).toBe(true);
    expect(text).toMatch(/Nothing here is a promise/);
    // Ground rules show as constraints.
    expect(text).toMatch(/Constraints.*custodian’s system/);
    // No first version or later list on a plan nobody has agreed yet.
    expect(text).not.toMatch(/first version|Saved for later|client portal/i);
    expect(text).not.toMatch(/college|nine years/i);
    expect(text).not.toMatch(/\b(price|pricing|fees?|quote)\b/i);
    // Activity counts are not shown as plan measures.
    expect(within(plan).queryByText(/Number of people using/)).toBeNull();

    // The consultant's side lives on the Summary tab: "I don't know" became something to find out.
    fireEvent.click(screen.getByRole('tab', { name: 'Summary' }));
    expect(document.querySelector('.summary')!.textContent).toMatch(/Measure hours spent on paperwork for two weeks/);
  });
});

describe('starting a conversation', () => {
  it('can start without any prep', () => {
    render(<App />);
    fireEvent.click(screen.getByText('Jump right in'));
    expect(screen.getByText('New conversation')).toBeTruthy();
    expect(screen.getByLabelText('Quick note')).toBeTruthy();
  });

  it('can start from a blank company with nothing filled in', () => {
    render(<App />);
    addCompany();
    fireEvent.click(screen.getByText('Start the conversation'));
    expect(screen.getByLabelText('Quick note')).toBeTruthy();
  });

  it('opens a prepped company, and keeps the research off the conversation and the plan', () => {
    prepTestCompany();
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /Example Meat Market/ }));
    expect((screen.getByLabelText('Business') as HTMLInputElement).value).toBe('Example Meat Market');
    expect((screen.getByLabelText('Person 1 name') as HTMLInputElement).value).toBe('Robin Example');
    expect((screen.getByLabelText('Person 1 role') as HTMLInputElement).value).toBe('Owner');
    expect((screen.getByLabelText('Person 2 name') as HTMLInputElement).value).toBe('Casey');
    expect((screen.getByLabelText('Website') as HTMLInputElement).value).toBe('https://example.com/');
    expect((screen.getByLabelText('Background research') as HTMLTextAreaElement).value).toMatch(/Sampleville/);
    fireEvent.click(screen.getByText('Start the conversation'));
    // Research stays on the prep page; the conversation screen shows only what matters live.
    expect(document.querySelector('main')!.textContent).not.toMatch(/Sampleville/);
    fireEvent.click(screen.getByRole('tab', { name: 'Plan' }));
    expect(document.querySelector('.plan')!.textContent).not.toMatch(/Sampleville|look up before/);
  });

  it('keeps added companies while the page is open', () => {
    render(<App />);
    addCompany();
    fireEvent.change(screen.getByLabelText('Business'), { target: { value: 'Lee Plumbing' } });
    fireEvent.change(screen.getByLabelText('Background research'), { target: { value: 'Family business, 6 crews.' } });
    fireEvent.click(screen.getByText('Start the conversation'));
    fireEvent.click(screen.getByLabelText('More'));
    fireEvent.click(screen.getByText('Back to companies'));
    leaveIfAsked();
    fireEvent.click(screen.getByRole('button', { name: /Lee Plumbing/ }));
    expect((screen.getByLabelText('Background research') as HTMLTextAreaElement).value).toBe('Family business, 6 crews.');
  });

  it('asks for the business first and takes several people', () => {
    render(<App />);
    addCompany();
    const fields = Array.from(document.querySelectorAll('.start-form input')) as HTMLInputElement[];
    expect(fields[0]).toBe(screen.getByLabelText('Business'));
    fireEvent.change(screen.getByLabelText('Business'), { target: { value: 'Lee Plumbing' } });
    fireEvent.change(screen.getByLabelText('Person 1 name'), { target: { value: 'Pat Lee' } });
    fireEvent.change(screen.getByLabelText('Person 1 role'), { target: { value: 'Owner' } });
    fireEvent.click(screen.getByText('+ Add another person'));
    fireEvent.change(screen.getByLabelText('Person 2 name'), { target: { value: 'Sam Ray' } });
    fireEvent.change(screen.getByLabelText('Person 2 role'), { target: { value: 'Office manager' } });
    fireEvent.click(screen.getByText('Start the conversation'));
    expect(screen.getByText('Lee Plumbing · With Pat Lee, Owner and Sam Ray, Office manager')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Pat and Sam' })).toBeTruthy();
  });

  it('says when you have talked with this company before', () => {
    const { unmount } = render(<App />);
    addCompany();
    fireEvent.change(screen.getByLabelText('Business'), { target: { value: 'Lee Plumbing' } });
    fireEvent.change(screen.getByLabelText('Person 1 name'), { target: { value: 'Pat Lee' } });
    fireEvent.click(screen.getByText('Start the conversation'));
    const note = screen.getByLabelText('Quick note');
    fireEvent.change(note, { target: { value: 'Invoices go out late every month.' } });
    fireEvent.submit(note.closest('form')!);
    fireEvent.click(screen.getByLabelText('More'));
    fireEvent.click(screen.getByText('Back to companies'));
    leaveIfAsked();
    unmount();
    render(<App />);
    addCompany();
    expect(screen.queryByText(/Previous conversation on file/)).toBeNull();
    fireEvent.change(screen.getByLabelText('Business'), { target: { value: 'lee plumbing' } });
    expect(screen.getByText(/Previous conversation on file/)).toBeTruthy();
  });
});

describe('a new client, typed notes', () => {
  it('works end to end without a microphone, and handles "I don\'t know"', async () => {
    render(<App />);
    addCompany();
    fireEvent.change(screen.getByLabelText('Person 1 name'), { target: { value: 'Pat Lee' } });
    fireEvent.click(screen.getByText('Start the conversation'));

    const note = screen.getByLabelText('Quick note');
    const say = (t: string) => {
      fireEvent.change(note, { target: { value: t } });
      fireEvent.submit(note.closest('form')!);
    };
    say('Scheduling jobs takes forever and we lose track of callbacks.');
    expect(q()).toMatch(/fixed/);
    say('We want to book every job within 2 days.');
    expect(q()).toMatch(/today/i);

    // Promise wording gets a gentle warning before it is even added.
    fireEvent.change(note, { target: { value: 'We guarantee it will save 20 hours' } });
    expect(screen.getByText(/sounds like a promise/i)).toBeTruthy();
    fireEvent.change(note, { target: { value: '' } });

    // A rough number they offer fills today's number as an estimate.
    say('Right now it takes maybe 4 to 6 days.');
    fireEvent.click(screen.getByRole('tab', { name: 'Plan' }));
    expect(document.querySelector('.plan')!.textContent).toMatch(/4 to 6 days \(estimate\)/);
  });

  it('keeps the session after a reload', () => {
    const { unmount } = render(<App />);
    addCompany();
    fireEvent.change(screen.getByLabelText('Person 1 name'), { target: { value: 'Pat Lee' } });
    fireEvent.click(screen.getByText('Start the conversation'));
    const note = screen.getByLabelText('Quick note');
    fireEvent.change(note, { target: { value: 'Invoices go out late every month.' } });
    fireEvent.submit(note.closest('form')!);
    unmount();
    render(<App />);
    expect(screen.getByText('Invoices go out late every month.')).toBeTruthy();
  });

  it('asks on the page before deleting a past conversation', () => {
    render(<App />);
    addCompany();
    fireEvent.change(screen.getByLabelText('Person 1 name'), { target: { value: 'Pat Lee' } });
    fireEvent.click(screen.getByText('Start the conversation'));
    const note = screen.getByLabelText('Quick note');
    fireEvent.change(note, { target: { value: 'Invoices go out late every month.' } });
    fireEvent.submit(note.closest('form')!);
    fireEvent.click(screen.getByLabelText('More'));
    fireEvent.click(screen.getByText('Back to companies'));
    leaveIfAsked();
    fireEvent.click(screen.getByLabelText('Delete conversation: Pat Lee'));
    fireEvent.click(screen.getByText('Keep'));
    expect(document.querySelector('.past')!.textContent).toMatch(/Pat Lee/);
    fireEvent.click(screen.getByLabelText('Delete conversation: Pat Lee'));
    fireEvent.click(screen.getByText('Delete'));
    expect(document.querySelector('.past')).toBeNull();
  });
});
