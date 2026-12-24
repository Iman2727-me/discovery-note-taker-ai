// @vitest-environment jsdom
// Going back and forth without losing anything: saved prep, resuming, and the browser's back/forward buttons.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { prepTestCompany } from './lib/__fixtures__/company';

beforeEach(() => {
  localStorage.clear();
  prepTestCompany();
  window.history.replaceState(null, '', '/');
  vi.stubGlobal('fetch', vi.fn(async () => new Response('not found', { status: 404 })));
});
const leaveIfAsked = () => {
  const b = screen.queryByText('Leave without downloading');
  if (b) fireEvent.click(b);
};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const note = (t: string) => {
  const n = screen.getByLabelText('Quick note');
  fireEvent.change(n, { target: { value: t } });
  fireEvent.submit(n.closest('form')!);
};
const settle = () => act(() => new Promise((r) => setTimeout(r, 30)));
const progress = () => screen.getByTestId('q-progress').textContent;

const addCompany = (org: string, owner = '') => {
  fireEvent.click(screen.getAllByText('+ Add a company')[0]);
  fireEvent.change(screen.getByLabelText('Business'), { target: { value: org } });
  fireEvent.change(screen.getByLabelText('Person 1 name'), { target: { value: owner } });
};

describe('the company list', () => {
  it('finds companies by name or person, and keeps a removed one removed', () => {
    const { unmount } = render(<App />);
    addCompany('Lee Plumbing', 'Pat Lee');
    addCompany('Example Bakery', 'Sam Ray');
    const search = screen.getByLabelText('Search companies');
    fireEvent.change(search, { target: { value: 'pat' } });
    expect(screen.getByRole('button', { name: /Lee Plumbing/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Example Meat Market/ })).toBeNull();
    fireEvent.change(search, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /Example Bakery/ }));
    fireEvent.click(screen.getByText('Remove company'));
    unmount();
    render(<App />);
    expect(screen.queryByRole('button', { name: /Example Bakery/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Lee Plumbing/ })).toBeTruthy();
  });
});

describe('refreshing the page', () => {
  it('keeps the company open on the prep page', () => {
    const { unmount } = render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /Example Meat Market/ }));
    unmount();
    render(<App />);
    expect((screen.getByLabelText('Business') as HTMLInputElement).value).toBe('Example Meat Market');
  });
});

describe('saved between visits', () => {
  it('keeps prepped companies after closing and reopening the page', () => {
    const { unmount } = render(<App />);
    fireEvent.click(screen.getAllByText('+ Add a company')[0]);
    fireEvent.change(screen.getByLabelText('Business'), { target: { value: 'Lee Plumbing' } });
    fireEvent.change(screen.getByLabelText('Background research'), { target: { value: 'Six crews.' } });
    fireEvent.click(screen.getByText('+ Add a question'));
    fireEvent.change(screen.getByLabelText('Question 1'), { target: { value: 'How do jobs get booked?' } });
    unmount();

    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /Lee Plumbing/ }));
    expect((screen.getByLabelText('Background research') as HTMLTextAreaElement).value).toBe('Six crews.');
    expect((screen.getByLabelText('Question 1') as HTMLTextAreaElement).value).toBe('How do jobs get booked?');
    expect(screen.getByRole('button', { name: /Example Meat Market/ })).toBeTruthy();
  });

  it('resumes a conversation from its company, with answers intact', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /Example Meat Market/ }));
    fireEvent.click(screen.getByText('Start the conversation'));
    note('Items sell out most weeks and we usually find out from customers');
    expect(progress()).toMatch(/^1 of 9/);

    fireEvent.click(screen.getByText('← Companies'));
    leaveIfAsked();
    // Back on the start page with the same company still selected.
    expect(screen.getByText(/1 of 9 answered/, { selector: '.start-form .mini' })).toBeTruthy();
    fireEvent.click(screen.getByText('Resume conversation'));
    expect(progress()).toMatch(/^1 of 9/);
    expect(screen.getByText(/Items sell out most weeks/, { selector: '.qans' })).toBeTruthy();
  });

  it('starts a fresh conversation when asked, keeping the old one', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /Example Meat Market/ }));
    fireEvent.click(screen.getByText('Start the conversation'));
    note('Items sell out most weeks and we usually find out from customers');
    fireEvent.click(screen.getByText('← Companies'));
    leaveIfAsked();
    fireEvent.click(screen.getByText('Start a new conversation'));
    expect(progress()).toMatch(/^0 of 9/);
    expect(JSON.parse(localStorage.getItem('dnt-session-ids')!)).toHaveLength(2);
  });
});

describe('browser back and forward', () => {
  it('goes back to the companies and forward into the conversation', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /Example Meat Market/ }));
    fireEvent.click(screen.getByText('Start the conversation'));
    note('Items sell out most weeks and we usually find out from customers');
    expect(window.location.hash).toMatch(/^#\/c\//);

    fireEvent.click(screen.getByRole('tab', { name: 'Plan' }));
    expect(window.location.hash).toMatch(/\/plan$/);

    window.history.back();
    await settle();
    expect(screen.getByRole('tab', { name: 'Conversation' }).getAttribute('aria-selected')).toBe('true');

    window.history.back();
    await settle();
    expect(screen.getByText('Resume conversation')).toBeTruthy();

    window.history.forward();
    await settle();
    expect(progress()).toMatch(/^1 of 9/);
  });

  it('opens the same conversation after a reload', () => {
    const { unmount } = render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /Example Meat Market/ }));
    fireEvent.click(screen.getByText('Start the conversation'));
    note('Items sell out most weeks and we usually find out from customers');
    unmount();
    render(<App />);
    expect(progress()).toMatch(/^1 of 9/);
  });
});

describe('download before leaving', () => {
  const capture = () => {
    const files: { name: string; text: Promise<string> }[] = [];
    const read = (b: Blob) =>
      new Promise<string>((r) => {
        const fr = new FileReader();
        fr.onload = () => r(String(fr.result));
        fr.readAsText(b);
      });
    vi.stubGlobal('URL', { ...URL, createObjectURL: (b: Blob) => (files.push({ name: '', text: read(b) }), 'blob:x'), revokeObjectURL: () => {} });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      files[files.length - 1].name = this.download;
    });
    return files;
  };

  it('asks before leaving a conversation that has not been downloaded, and downloads everything in one file', async () => {
    const files = capture();
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /Example Meat Market/ }));
    fireEvent.click(screen.getByText('Start the conversation'));
    note('Items sell out most weeks and we usually find out from customers');

    fireEvent.click(screen.getByText('← Companies'));
    expect(screen.getByRole('dialog').textContent).toMatch(/Download before you go/);
    fireEvent.click(screen.getByText('Download everything'));

    // Left the conversation, with one file holding answers, plan and transcript.
    expect(screen.getByText('Resume conversation')).toBeTruthy();
    expect(files).toHaveLength(1);
    expect(files[0].name).toMatch(/^example-meat-market-\d{4}-\d{2}-\d{2}\.md$/);
    const text = await files[0].text;
    expect(text).toMatch(/## Questions and answers/);
    expect(text).toMatch(/\*\*Sell-outs: How often do items sell out/);
    expect(text).toMatch(/Items sell out most weeks/);
    expect(text).toMatch(/### Not answered yet/);
    expect(text).toMatch(/## Transcript/);
    expect(text).toMatch(/Nothing here is a promise/); // the plan
  });

  it('does not ask again once downloaded, until something changes', () => {
    capture();
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /Example Meat Market/ }));
    fireEvent.click(screen.getByText('Start the conversation'));
    note('Items sell out most weeks and we usually find out from customers');
    fireEvent.click(screen.getByRole('button', { name: /^Download$/ }));
    fireEvent.click(screen.getByText('← Companies'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('Resume conversation')).toBeTruthy();

    fireEvent.click(screen.getByText('Resume conversation'));
    note('Wholesale comes in on a monday.com form');
    fireEvent.click(screen.getByText('← Companies'));
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.click(screen.getByText('Stay'));
    expect(screen.getByTestId('q-progress')).toBeTruthy();
  });

  it('has the browser warn before closing the tab with changes not downloaded', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /Example Meat Market/ }));
    fireEvent.click(screen.getByText('Start the conversation'));
    const quiet = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(quiet);
    expect(quiet.defaultPrevented).toBe(false);
    note('Items sell out most weeks and we usually find out from customers');
    const warned = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(warned);
    expect(warned.defaultPrevented).toBe(true);
  });
});

describe('when the browser cannot save', () => {
  it('says so instead of losing work silently', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /Example Meat Market/ }));
    fireEvent.click(screen.getByText('Start the conversation'));
    const real = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
      if (k.startsWith('dnt-session-')) throw new DOMException('full', 'QuotaExceededError');
      return real.call(this, k, v);
    });
    note('Items sell out most weeks and we usually find out from customers');
    expect(screen.getByRole('alert').textContent).toMatch(/storage is full/);
  });
});

describe('prep page', () => {
  it('puts start and resume above the form, and folds the question list away', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /Example Meat Market/ }));
    const start = screen.getByText('Start the conversation');
    expect(start.compareDocumentPosition(screen.getByLabelText('Business')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByLabelText('Question 1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Questions to get answered/ }));
    expect(screen.queryByLabelText('Question 1')).toBeNull();
    expect(screen.getByText(/9 questions, 4 marked must ask/)).toBeTruthy();
    expect(localStorage.getItem('dnt-prep-questions-open')).toBe('0');
    fireEvent.click(screen.getByText('Show them'));
    expect(screen.getByLabelText('Question 1')).toBeTruthy();
  });
});
