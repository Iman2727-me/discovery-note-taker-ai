// Test data only: a made-up company with prepped questions. Not a real business. Not used by the app.
import type { Company } from '../types';

export const TEST_COMPANY: Company = {
  id: 'test-company',
  org: 'Example Meat Market',
  website: 'https://example.com/',
  people: [
    { name: 'Robin Example', role: 'Owner' },
    { name: 'Casey', role: 'Operations' },
  ],
  background: 'Five stores near Sampleville, an online shop, bulk and wholesale.',
  questions: [
    { group: 'Discovery', importance: 3, label: 'Goal for next year', q: 'What would you most like to be different about the business a year from now?' },
    { group: 'Discovery', importance: 3, label: 'Hardest to run smoothly', q: 'Which part of the business is hardest to keep running smoothly week to week?' },
    { group: 'Operations', label: 'Online orders', q: 'How do online orders get from the website to the customer’s door, and how long does it take?' },
    { group: 'Operations', importance: 3, label: 'Inventory across channels', q: 'How do you keep inventory in step across the stores, online and wholesale?' },
    { group: 'Operations', label: 'Sell-outs', q: 'How often do items sell out, and how do you find out?' },
    { group: 'Operations', importance: 1, label: 'Processing plan', q: 'How do you decide what to process each week, and how far ahead do you plan?' },
    { group: 'Data & systems', label: 'Tools and systems', q: 'What tools and systems do you use today beyond Shopify, and do they talk to each other?' },
    { group: 'Metric discovery', importance: 3, label: 'Weekly numbers', q: 'What numbers do you look at each week, and where do they come from?' },
    { group: 'Fit & decision', label: 'Off limits', q: 'What is off limits or can’t change in how you work?' },
  ],
};

/** Puts the company in browser storage, as if someone had prepped it earlier. */
export const prepTestCompany = () => localStorage.setItem('dnt-companies', JSON.stringify([TEST_COMPANY]));
