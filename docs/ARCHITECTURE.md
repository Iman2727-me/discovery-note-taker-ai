# Architecture

## Where things are

| Path | What it does |
|---|---|
| `src/lib/engine.ts` | The built-in rules: sorts notes, builds measures, suggests follow-ups, makes the plan. No network, no React. |
| `src/lib/questions.ts` | Matches speech to the prep questions, and merges AI answers and changes to the list |
| `src/lib/ai.ts` | Calls the server and checks what comes back before it reaches the session |
| `src/App.tsx`, `src/PlanView.tsx` | The pages |
| `src/AiSettings.tsx` | The Connect AI dialog |
| `src/useSpeech.ts` | The browser's speech recognition |
| `src/brand.ts` | Product name and sign-off |
| `server/analyze.ts` | Prompts, reply formats, and the Claude call |
| `server/openaiCompatible.ts` | The call to every other provider |
| `server/settings.ts` | Which provider is in use; checks and holds the key |
| `server/http.ts` | Request limits and origin checks, shared by `npm run dev` and `npm start` |
| `netlify/functions/` | Thin wrappers for hosting on Netlify |

## Rules first, AI second

Each new phrase goes through the rules straight away, in the browser. If AI is connected, a request follows and its result refines what the rules produced. A missing key, a lost connection or a bad reply therefore never stops a live meeting: the page keeps working and AI help shows as off or paused.

There are five AI jobs, each with its own prompt and Zod schema in `server/analyze.ts`:

| Mode | When | Job |
|---|---|---|
| `answers` | About half a second after a new phrase | Answer the prep questions, adjust the list |
| `analyze` | When notes settle | Sort notes, name measures, suggest follow-ups |
| `questions` | On request, during prep | Suggest questions from the research |
| `plan` | When the plan or summary is opened | Write the plan |
| `project` | On request | Turn the owner's choices into a project board |

Only one `answers` request runs at a time. If more is said meanwhile, one more runs right after, which bounds both cost and out-of-order results.

## Not trusting the model

The prompts ask for grounded answers, and the code checks. `checkPlan`, `checkProject`, `mergeAnalysis`, `mergeAiAnswers` and `mergeAgenda` drop:

- figures that don't appear in what was said
- pricing and promise wording
- supporting quotes that aren't in the transcript
- time estimates in decisions and project stages
- changes to anything the user typed, edited or restored

The number check compares figures, not meaning. It catches invented numbers. It can't catch a real number attached to the wrong subject.

## Caching long transcripts

For Claude, the transcript is sent as blocks of 40 lines, with a cache point on the last finished block. Finished blocks never change, so each live update reuses them and only the newest lines are processed in full. The questions change often, so they go last. See `answersContent` and its tests.

## Providers

Claude goes through the Anthropic SDK with structured output. Other providers go through the OpenAI chat-completions format, using a JSON Schema made from the same Zod schema. The schema is also in the prompt, so a service that rejects `response_format` gets a second try without it. Every reply is validated with Zod either way.

## Keys and the local server

- A key comes from the environment (or `.env`), or from the Connect AI dialog. A key from the dialog lives in the server's memory only.
- The dialog works only when the request comes from this computer and is addressed to `localhost`. On a hosted copy it is read-only; otherwise a visitor could point the server at an address of their choosing.
- Requests whose `Origin` or `Sec-Fetch-Site` header shows they came from another website are refused, so a page open in another tab can't spend your credit.
- Checking `Host` stops an outside domain that resolves to your computer from reaching the API.

## Storage

Each conversation has its own `localStorage` key, so saving one phrase doesn't rewrite every conversation. If the browser refuses to save, the page says so.

## Hosting

The page is static, and works on any static host without AI. To host it with AI, set the variables in `.env.example` on the server.

**The app has no sign-in or rate limit. With a key set, anyone who can reach it can spend your credit.** Put it behind something that checks who is visiting, and set a spending limit with the provider.

- **Docker:** `docker build -t discovery-note-taker .`, then `docker run -p 127.0.0.1:8080:8080 --env-file .env discovery-note-taker`. The `127.0.0.1` keeps it to your own computer.
- **Google Cloud Run:** deploy from source with `--no-allow-unauthenticated`, so only accounts you allow can open it. Keep the key in Secret Manager.
- **Netlify:** `netlify.toml` has the build settings. Turn on site protection before adding a key.
