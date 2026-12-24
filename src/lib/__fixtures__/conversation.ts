// Test data only: a made-up client and conversation. Not a real person or firm. Not used by the app.
import type { Client } from '../types';

export const TEST_CLIENT: Client = {
  org: 'Example Wealth Partners',
  people: [{ name: 'Sarah Kim', role: 'Operations Lead' }],
};

/** What the client says, in order. */
export const TEST_SCRIPT: string[] = [
  'New client onboarding takes forever. It is a lot of back-and-forth on paperwork.',
  'I want our advisors spending their time with clients, not chasing forms.',
  "I've been here nine years, I actually started as an advisor.",
  'If we could get onboarding under a week, that would be huge.',
  "Right now it's about 21 days from the first meeting to a funded account. We can pull that from our CRM.",
  'Advisors say they lose hours every week to paperwork.',
  "Honestly, I don't know. Nobody has ever tracked that.",
  "It'd also be nice to see how many people are using the new tool each week.",
  'Account opening has to stay inside our custodian’s system, and compliance signs off on any new tool.',
  'The intake questionnaire and chasing missing documents are the worst parts.',
  'Clients have told us it feels like starting over with a new firm.',
  "The client portal is a whole other project, let's leave that for later.",
  'January is our quietest month, a good time to try something.',
  'Our ops coordinator, Dana, already keeps the weekly pipeline report.',
  "My son starts college next fall, so I'm out a few Fridays in the spring.",
];
