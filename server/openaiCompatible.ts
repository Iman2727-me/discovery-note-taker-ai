// For any service that speaks the OpenAI chat-completions format: OpenAI, Gemini, OpenRouter,
// a model running on this computer through Ollama or LM Studio, and others.
import { z } from 'zod/v4';
import type { AiSettings } from './settings';

/** The JSON object in a reply, even if the model wrapped it in a code fence or a sentence. */
export function pickJson(text: string): unknown {
  const from = text.indexOf('{');
  const to = text.lastIndexOf('}');
  if (from < 0 || to < from) throw new Error('no-output');
  return JSON.parse(text.slice(from, to + 1));
}

export async function callCompatible<T extends z.ZodType>(s: AiSettings, system: string, user: string, schema: T): Promise<z.infer<T>> {
  const shape = z.toJSONSchema(schema) as Record<string, unknown>;
  delete shape.$schema;
  const send = (structured: boolean) =>
    fetch(`${s.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(s.apiKey ? { authorization: `Bearer ${s.apiKey}` } : {}) },
      signal: AbortSignal.timeout(120_000),
      body: JSON.stringify({
        model: s.model,
        messages: [
          { role: 'system', content: `${system}\n\nReply with one JSON object and nothing else. It must match this JSON Schema:\n${JSON.stringify(shape)}` },
          { role: 'user', content: user },
        ],
        ...(structured ? { response_format: { type: 'json_schema', json_schema: { name: 'result', strict: true, schema: shape } } } : {}),
      }),
    });
  let r = await send(true);
  // Some services don't know response_format; the schema is in the prompt too, so ask again without it.
  if (r.status === 400 || r.status === 422) r = await send(false);
  if (!r.ok) throw new Error(`service answered ${r.status}`);
  const body = (await r.json()) as { choices?: { message?: { content?: string | null } }[] };
  return schema.parse(pickJson(body.choices?.[0]?.message?.content ?? ''));
}
