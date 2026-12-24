import { describe, expect, it } from 'vitest';
import { mergeAnalysis } from './ai';
import { addEntry, newSession, suggestions } from './engine';

describe('folding in Claude’s answer safely', () => {
  let s = newSession({ org: 'Lee Plumbing', people: [{ name: 'Pat Lee', role: '' }] });
  s = addEntry(s, 'Scheduling jobs takes forever.');
  s = addEntry(s, 'We want to book every job within 2 days.');
  const [e1, e2] = s.entries;
  const m = s.measures[0];

  const out = {
    entries: [
      { id: e1.id, kind: 'problem' as const, short: 'Booking jobs is slow' },
      { id: e2.id, kind: 'goal' as const, short: 'Book jobs within 2 days, guaranteed' },
    ],
    measures: [{ id: m.id, name: 'Days from call to booked job', today: '9 days', aim: 'within 2 days', how: 'ServiceTitan', owner: '', activity: false }],
    suggestions: [
      { q: 'How long does it take today, from first call to booked job?', why: 'They named a target but not where they start.' },
      { q: 'Could we cut it by 80%?', why: 'Most shops see 80% gains.' },
      { q: 'What would our fee be?', why: 'Pricing.' },
    ],
    headline: 'Book jobs faster without dropping callbacks',
  };
  const merged = mergeAnalysis(s, out, s.entries.length);

  it('takes plain-language rewording', () => {
    expect(merged.entries[0].short).toBe('Booking jobs is slow');
    expect(merged.measures[0].name).toBe('Days from call to booked job');
    expect(merged.aiHeadline).toBe('Book jobs faster without dropping callbacks');
  });
  it('drops promises, invented numbers and pricing', () => {
    expect(merged.entries[1].short).toBeUndefined();
    expect(merged.measures[0].today).toBe('');
    expect(merged.measures[0].how).toBe('ServiceTitan');
    expect(merged.aiSuggestions.map((x) => x.q)).toEqual(['How long does it take today, from first call to booked job?']);
  });
  it('never overwrites what a person typed', () => {
    const edited = { ...s, measures: s.measures.map((x) => ({ ...x, how: 'whiteboard', edited: ['how' as const] })) };
    expect(mergeAnalysis(edited, out, 2).measures[0].how).toBe('whiteboard');
  });
  it('puts Claude’s ideas after the measure checks', () => {
    const list = suggestions(merged);
    expect(list[0].id).toMatch(/^today:/);
    expect(list.some((x) => x.from === 'claude')).toBe(true);
  });
});
