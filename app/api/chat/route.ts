import { NoProviderError, streamChat, type ChatMessage } from "../../lib/llm";
import { SYSTEM_PROMPT } from "../../lib/oakridge-knowledge";
import { PHONE_PRIMARY } from "../../lib/contact";

const MAX_TURNS = 12; // most recent messages sent to the model
const MAX_CHARS = 1000; // per message

// Light per-IP throttle to protect the free quotas (per server instance).
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 10;
const hits = new Map<string, number[]>();

function rateLimited(ip: string): boolean {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) hits.clear();
  return recent.length > MAX_PER_WINDOW;
}

const UNAVAILABLE = `Sorry — Oakridge Chat is resting right now. Please call us at ${PHONE_PRIMARY.label} or use our Contact page, and we'll be glad to help.`;

export async function POST(request: Request) {
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  if (rateLimited(ip)) {
    return new Response("You're sending messages quickly — please wait a moment and try again.", { status: 429 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return new Response("Bad request", { status: 400 });
  }

  const raw = (body as { messages?: unknown })?.messages;
  if (!Array.isArray(raw)) return new Response("Bad request", { status: 400 });

  const history: ChatMessage[] = raw
    .filter(
      (m): m is { role: "user" | "assistant"; content: string } =>
        !!m &&
        (m.role === "user" || m.role === "assistant") &&
        typeof m.content === "string" &&
        m.content.trim().length > 0,
    )
    .slice(-MAX_TURNS)
    .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_CHARS) }));

  if (history.length === 0 || history[history.length - 1].role !== "user") {
    return new Response("Bad request", { status: 400 });
  }

  try {
    const stream = await streamChat([{ role: "system", content: SYSTEM_PROMPT }, ...history], request.signal);
    return new Response(stream, {
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  } catch (err) {
    if (err instanceof NoProviderError) console.error(`[chat] ${err.message}`);
    else console.error("[chat] unexpected error:", err);
    return new Response(UNAVAILABLE, { status: 503 });
  }
}
