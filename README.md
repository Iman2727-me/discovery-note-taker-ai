# DiscoveryNoteTaker AI

A web app for a consultant's first conversation with a client. It listens (or takes typed notes), fills in the questions you wanted answered, suggests what to ask next, and turns the conversation into a plan you can show at the end.

First meetings are hard to run and record at the same time. This app does the recording, and it is strict about it: a number appears in the plan only if somebody said it.

![A conversation in progress: two of four questions answered, and the plan taking shape on the right](docs/images/conversation.png)

It works with no account and no API key, using built-in rules. Connect your own AI for written answers, suggested questions and a fuller plan.

## Quick start

You need [Node.js](https://nodejs.org/) 22.12 or newer.

```
git clone https://github.com/Iman2727-me/discovery-note-taker-ai.git
cd discovery-note-taker-ai
npm install
npm run dev
```

Open the address it prints, usually http://localhost:5173.

### Try it in two minutes, without a key

The app starts empty, so make up a client:

1. Choose **Add a company** and call it anything.
2. Choose **Add a question** and type `What tools do you use today?`
3. Choose **Start the conversation**, then open **Notes and transcript**.
4. Type these notes one at a time, pressing Enter after each:
   - `What tools do you use today?`
   - `We use a shared calendar and a spreadsheet.`
   - `We want to book every job within 2 days.`
   - `Right now it takes maybe 4 to 6 days.`
   - `The shared calendar has to stay.`
5. The question turns green with its answer. Open **Plan**: today's number, the target and the constraint are there, and the rough number is marked as an estimate.

To speak instead of typing, use Chrome or Edge and press the microphone.

## Connect your own AI (optional)

Choose **Connect AI** in the app, pick a provider and paste your key. The app checks the key and model name before using them.

![The Connect AI dialog, with Claude selected](docs/images/connect-ai.png)

| Provider | What you need |
|---|---|
| **Claude** (recommended) | A key from the [Claude Console](https://platform.claude.com/). The app was designed and its prompts were written for Claude. The default model is `claude-opus-5-5`. |
| OpenAI, Google Gemini, OpenRouter | A key and a model name |
| Ollama | A model running on your computer. No key. |
| Anything else with an OpenAI-style API | Its address, a model name, and a key if it needs one |

A key typed in the app is held in the local server's memory and forgotten when you stop it. To keep it between runs, copy `.env.example` to `.env`, fill it in and restart. `.env` is git-ignored.

**Cost.** With AI connected, each new phrase can trigger a call billed to your account, one live-answer call at a time. With Claude, finished parts of the transcript are cached to keep long meetings cheaper. Setting a spending limit with your provider is a good idea.

### What changes with AI

| | Built-in rules | With AI |
|---|---|---|
| Answers to your questions | The client's words, filed under the question you asked | A short written answer, combined from anywhere in the conversation, with the quotes it came from |
| Prep questions | You write them | It can also suggest some from your research |
| Question list during the talk | Stays as you wrote it | It can add, reorder or set aside open questions. Ones you answered, added or restored stay put. |
| Plan | Numbers, targets and constraints that came up | Also where help would pay off, decisions for the owner, and a project board |

## How it stays honest

These rules are enforced in code, on the AI's output as well as the built-in rules:

- A figure nobody said is rejected (`numbersAreGrounded` in `src/lib/engine.ts`).
- "I don't know" becomes something to find out. The app never fills in a guess.
- Counts of activity, such as logins, are flagged as not being results.
- Promises and pricing are kept off the plan.
- Personal notes about the client stay on your side of the screen.
- Anything you typed or corrected yourself is never overwritten.

## How it works

```mermaid
flowchart LR
  A[Speech or typed notes] --> B[Built-in rules<br/>src/lib/engine.ts]
  B --> D[Questions, measures, plan]
  A -. if AI is connected .-> C[Local server<br/>server/]
  C --> E[Claude or another provider]
  E --> F[Checks: numbers, pricing,<br/>promises, your edits]
  F --> D
  D --> G[(This browser's storage)]
```

The rules always run in the browser. The server exists to keep the key out of the page and to talk to the provider. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) covers the design and the reasons behind it.

**Built with** React 18, TypeScript, Vite, Zod, the Anthropic SDK, Vitest and the browser's Web Speech API.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Runs the app for development |
| `npm start` | Builds it and serves the finished version at http://localhost:8080 |
| `npm test` | Runs the tests. They use stand-in services, so they need no key and cost nothing. |
| `npm run build` | Type-checks and builds the page into `dist/` |
| `npm run build:demo` | Makes `dist-demo/index.html`, the whole app in one file, without AI or the microphone |

## Make it yours

Change the name in `src/brand.ts`, and the colours, font and corner radius at the top of `src/styles.css`.

## Privacy and security

- Companies, notes and transcripts are saved in your browser on your computer. The app has no accounts, analytics or database.
- With AI connected, the transcript, notes, questions, and client names and roles go to the provider you chose. Your background research goes too, when it suggests questions or tidies notes.
- The app saves no audio. Your browser may send audio to its maker's speech service to turn it into text. The app reminds you to ask the client before the microphone starts.
- The key is never sent back to the page or saved in the browser.
- `npm run dev` and `npm start` accept API requests only from your own computer, and refuse requests sent by other websites.

**Before hosting it with a key:** the app has no sign-in, so anyone who can open a hosted copy can spend your credit. Host it without a key, or put it behind a login. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#hosting) has the details.

## Limitations

- The built-in rules match English words and phrases. They miss unusual wording, and you can correct any note by hand.
- Speech recognition needs Chrome or Edge, and it doesn't tell speakers apart.
- Data stays in one browser. Use **Download** to keep a copy or move it elsewhere.
- The AI connections in this version were tested against stand-in services, not live provider accounts, and the microphone was not part of that testing. Typed notes and the built-in rules were tested in a real browser.
- Smaller AI models may return replies that don't fit the expected format. When that happens the app keeps going on its rules.
- The number check confirms that a figure was said, not that it was attached to the right thing. Read the plan before you share it.

## License

[MIT](LICENSE)

Built with help from Claude (Anthropic).
