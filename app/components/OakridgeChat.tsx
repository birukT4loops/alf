"use client";

import { useEffect, useRef, useState } from "react";
import { PHONE_PRIMARY } from "../lib/contact";

type Msg = { role: "user" | "assistant"; content: string };

const GREETING: Msg = {
  role: "assistant",
  content:
    "Hello! I'm Oakridge Chat. Ask me anything about Oakridge Manor Living — our care, services, rooms, or how to schedule a tour.",
};

const SUGGESTIONS = [
  "What services do you offer?",
  "Where are you located?",
  "How much does a room cost?",
  "How do I schedule a tour?",
];

const font = { fontFamily: "var(--font-open-sans), Arial, sans-serif" };

export default function OakridgeChat() {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Msg[]>([GREETING]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages, open]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  useEffect(() => () => abortRef.current?.abort(), []);

  async function send(text: string) {
    const content = text.trim();
    if (!content || busy) return;

    const history: Msg[] = [...messages, { role: "user", content }];
    setMessages([...history, { role: "assistant", content: "" }]);
    setInput("");
    setBusy(true);

    const controller = new AbortController();
    abortRef.current = controller;

    const setReply = (reply: string) =>
      setMessages((prev) => [...prev.slice(0, -1), { role: "assistant", content: reply }]);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // The greeting is UI-only; don't send it to the model.
        body: JSON.stringify({ messages: history.slice(1) }),
        signal: controller.signal,
      });

      if (!res.ok || !res.body) {
        setReply(
          (await res.text().catch(() => "")) ||
            `Sorry, something went wrong. Please call us at ${PHONE_PRIMARY.label}.`,
        );
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let reply = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        reply += decoder.decode(value, { stream: true });
        setReply(reply);
      }
      if (!reply.trim()) {
        setReply(`Sorry, I couldn't answer that just now. Please call us at ${PHONE_PRIMARY.label}.`);
      }
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        setReply(`Sorry, I couldn't connect. Please call us at ${PHONE_PRIMARY.label}.`);
      }
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  }

  return (
    <div className="fixed bottom-4 right-4 sm:bottom-6 sm:right-6 z-50 flex flex-col items-end gap-3" style={font}>
      {open && (
        <section
          role="dialog"
          aria-label="Oakridge Chat"
          className="w-[calc(100vw-2rem)] sm:w-[380px] h-[min(560px,calc(100vh-7rem))] flex flex-col rounded-2xl shadow-2xl overflow-hidden border"
          style={{ backgroundColor: "#fff", borderColor: "rgba(183,127,11,0.3)" }}
        >
          <header
            className="flex items-center justify-between px-4 py-3"
            style={{ backgroundColor: "var(--brand-green)", color: "#fff" }}
          >
            <div>
              <p className="text-lg leading-tight" style={{ fontFamily: "var(--font-playfair), Georgia, serif" }}>
                Oakridge Chat
              </p>
              <p className="text-xs opacity-90">Ask us about Oakridge Manor Living</p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close chat"
              className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-white/15 transition-colors"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </header>

          <div
            ref={listRef}
            className="flex-1 overflow-y-auto px-4 py-4 space-y-3"
            style={{ backgroundColor: "var(--cream)" }}
            aria-live="polite"
          >
            {messages.map((m, i) => (
              <div key={i} className={m.role === "user" ? "flex justify-end" : "flex justify-start"}>
                <div
                  className="max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap"
                  style={
                    m.role === "user"
                      ? { backgroundColor: "var(--brand-green)", color: "#fff", borderBottomRightRadius: 4 }
                      : { backgroundColor: "#fff", color: "var(--text-dark)", borderBottomLeftRadius: 4, border: "1px solid rgba(183,127,11,0.2)" }
                  }
                >
                  {m.content || (
                    <span className="inline-flex gap-1" aria-label="Oakridge Chat is typing">
                      <span className="w-1.5 h-1.5 rounded-full bg-current opacity-50 animate-bounce" />
                      <span className="w-1.5 h-1.5 rounded-full bg-current opacity-50 animate-bounce [animation-delay:150ms]" />
                      <span className="w-1.5 h-1.5 rounded-full bg-current opacity-50 animate-bounce [animation-delay:300ms]" />
                    </span>
                  )}
                </div>
              </div>
            ))}

            {messages.length === 1 && (
              <div className="flex flex-wrap gap-2 pt-1">
                {SUGGESTIONS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => send(s)}
                    className="text-xs px-3 py-1.5 rounded-full border transition-colors hover:bg-white"
                    style={{ borderColor: "var(--gold)", color: "var(--gold-deep)" }}
                  >
                    {s}
                  </button>
                ))}
              </div>
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              send(input);
            }}
            className="flex items-end gap-2 p-3 border-t"
            style={{ borderColor: "rgba(183,127,11,0.2)" }}
          >
            <textarea
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send(input);
                }
              }}
              rows={1}
              maxLength={1000}
              placeholder="Type your question…"
              aria-label="Your message"
              className="flex-1 resize-none rounded-xl border px-3 py-2 text-sm outline-none focus:ring-2 max-h-28"
              style={{ borderColor: "rgba(0,0,0,0.15)", color: "var(--text-dark)" }}
            />
            <button
              type="submit"
              disabled={busy || !input.trim()}
              aria-label="Send message"
              className="w-10 h-10 rounded-full flex items-center justify-center text-white transition-opacity disabled:opacity-40"
              style={{ backgroundColor: "var(--brand-green)" }}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z" />
              </svg>
            </button>
          </form>
          <p className="text-[10px] text-center pb-2 px-3" style={{ color: "var(--text-light)" }}>
            AI assistant — please confirm details with our team.
          </p>
        </section>
      )}

      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={open ? "Close Oakridge Chat" : "Open Oakridge Chat"}
        className="flex items-center gap-2 rounded-full shadow-xl pl-4 pr-5 py-3 text-white font-semibold text-sm transition-transform hover:scale-105"
        style={{ backgroundColor: "var(--brand-green)", border: "2px solid var(--gold-light)" }}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z" />
        </svg>
        {open ? "Close" : "Oakridge Chat"}
      </button>
    </div>
  );
}
