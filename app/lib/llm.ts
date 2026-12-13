// Server-only: free-tier LLM providers with automatic failover.
//
// Every provider below speaks the OpenAI chat-completions format, so one client
// covers them all. Keys come from env vars; each var may hold several keys
// separated by commas. On a rate limit / quota error (or any failure before the
// first token) we put that key on a short cooldown and move to the next one.

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

type ProviderDef = {
  id: string;
  url: string;
  keyEnv: string;
  modelEnv: string;
  defaultModel: string;
  extraHeaders?: Record<string, string>;
};

const PROVIDERS: ProviderDef[] = [
  {
    id: "groq",
    url: "https://api.groq.com/openai/v1/chat/completions",
    keyEnv: "GROQ_API_KEY",
    modelEnv: "GROQ_MODEL",
    defaultModel: "openai/gpt-oss-120b,openai/gpt-oss-20b",
  },
  {
    id: "gemini",
    url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    keyEnv: "GEMINI_API_KEY",
    modelEnv: "GEMINI_MODEL",
    defaultModel: "gemini-2.5-flash",
  },
  {
    id: "cerebras",
    url: "https://api.cerebras.ai/v1/chat/completions",
    keyEnv: "CEREBRAS_API_KEY",
    modelEnv: "CEREBRAS_MODEL",
    defaultModel: "llama-3.3-70b",
  },
  {
    id: "openrouter",
    url: "https://openrouter.ai/api/v1/chat/completions",
    keyEnv: "OPENROUTER_API_KEY",
    modelEnv: "OPENROUTER_MODEL",
    // Free models change often; "openrouter/free" routes to whichever is up.
    defaultModel: "openrouter/free,google/gemma-4-31b-it:free,nvidia/nemotron-3.5-lightning:free",
    extraHeaders: { "X-Title": "Oakridge Chat" },
  },
  {
    id: "mistral",
    url: "https://api.mistral.ai/v1/chat/completions",
    keyEnv: "MISTRAL_API_KEY",
    modelEnv: "MISTRAL_MODEL",
    defaultModel: "mistral-small-latest",
  },
];

type Endpoint = { label: string; url: string; key: string; model: string; headers: Record<string, string> };

function endpoints(): Endpoint[] {
  // Optional LLM_PROVIDER_ORDER="gemini,groq,..." to change priority.
  const order = (process.env.LLM_PROVIDER_ORDER ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const ranked = [...PROVIDERS].sort((a, b) => {
    const ia = order.indexOf(a.id);
    const ib = order.indexOf(b.id);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });

  return ranked.flatMap((p) =>
    (process.env[p.keyEnv] ?? "")
      .split(",")
      .map((k) => k.trim())
      .filter(Boolean)
      .flatMap((key, i) =>
        // A model env var may also list several models; each is tried in turn.
        (process.env[p.modelEnv]?.trim() || p.defaultModel)
          .split(",")
          .map((m) => m.trim())
          .filter(Boolean)
          .map((model) => ({
            label: `${p.id}#${i + 1}:${model}`,
            url: p.url,
            key,
            model,
            headers: p.extraHeaders ?? {},
          })),
      ),
  );
}

// key label -> time (ms) until which it is skipped. Per server instance.
const cooldownUntil = new Map<string, number>();

function cooldownMs(res: Response | null): number {
  const retryAfter = Number(res?.headers.get("retry-after"));
  if (Number.isFinite(retryAfter) && retryAfter > 0) return Math.min(retryAfter, 3600) * 1000;
  if (res?.status === 429) return 60_000;
  if (res?.status === 401 || res?.status === 403) return 3_600_000; // bad/revoked key
  return 30_000;
}

export class NoProviderError extends Error {}

/**
 * Streams the reply as plain text. Tries each configured key in turn until one
 * starts answering; throws NoProviderError if none can.
 */
export async function streamChat(messages: ChatMessage[], signal?: AbortSignal): Promise<ReadableStream<Uint8Array>> {
  const all = endpoints();
  if (all.length === 0) throw new NoProviderError("No LLM API keys are configured.");

  const now = Date.now();
  const ready = all.filter((e) => (cooldownUntil.get(e.label) ?? 0) <= now);
  // If everything is cooling down, still try them all rather than refuse outright.
  const queue = ready.length > 0 ? ready : all;

  for (const ep of queue) {
    let res: Response | null = null;
    // Time limit applies only until the first words arrive, not the whole reply.
    const firstTokenTimeout = new AbortController();
    const timer = setTimeout(() => firstTokenTimeout.abort(), 25_000);
    try {
      res = await fetch(ep.url, {
        method: "POST",
        signal: AbortSignal.any([firstTokenTimeout.signal, ...(signal ? [signal] : [])]),
        headers: { Authorization: `Bearer ${ep.key}`, "Content-Type": "application/json", ...ep.headers },
        body: JSON.stringify({
          model: ep.model,
          messages,
          stream: true,
          temperature: 0.4,
          max_tokens: 1500, // headroom for "thinking" models that reason before answering
        }),
      });
      if (res.ok && res.body) {
        // Wait for real text before committing: some models end with no answer.
        const reader = toTextStream(res.body).getReader();
        let first: Uint8Array | undefined;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value?.length) {
            first = value;
            break;
          }
        }
        clearTimeout(timer);
        if (first) {
          cooldownUntil.delete(ep.label);
          return prepend(first, reader);
        }
        console.warn(`[chat] ${ep.label} returned an empty reply`);
        continue; // no cooldown: an empty reply is usually a one-off
      }
      console.warn(`[chat] ${ep.label} responded ${res.status}: ${(await res.text()).slice(0, 300)}`);
    } catch (err) {
      if (signal?.aborted) throw err;
      console.warn(`[chat] ${ep.label} failed:`, err instanceof Error ? err.message : err);
    } finally {
      clearTimeout(timer);
    }
    cooldownUntil.set(ep.label, Date.now() + cooldownMs(res));
  }

  throw new NoProviderError("All LLM providers are unavailable right now.");
}

function prepend(first: Uint8Array, rest: ReadableStreamDefaultReader<Uint8Array>): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(first);
    },
    async pull(controller) {
      try {
        const { done, value } = await rest.read();
        if (done) controller.close();
        else controller.enqueue(value);
      } catch {
        controller.close(); // provider dropped mid-reply: keep what was sent
      }
    },
    cancel(reason) {
      return rest.cancel(reason);
    },
  });
}

// OpenAI-style SSE ("data: {...}\n\n") -> plain UTF-8 text chunks.
function toTextStream(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";

  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        buffer += decoder.decode(chunk, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          const data = line.trim();
          if (!data.startsWith("data:")) continue;
          const payload = data.slice(5).trim();
          if (payload === "[DONE]") continue;
          try {
            const text = JSON.parse(payload)?.choices?.[0]?.delta?.content;
            if (typeof text === "string" && text) controller.enqueue(encoder.encode(text));
          } catch {
            // ignore keep-alives / partial junk
          }
        }
      },
    }),
  );
}
