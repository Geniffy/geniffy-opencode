// A session as the add-on writes it down itself: Cursor and OpenCode keep no file of one that an add-on can read. Every
// prompt, answer and tool call goes here the moment its hook tells of it, one line each, secrets removed and long ones
// cut already (record.mjs). Lines are only ever added, so hooks that run side by side lose nothing of each other's, and a
// save reads on from where the last one stopped.
//   ~/.geniffy/<tool>/sessions/<session>.jsonl   { timestamp, version, model, branch, messages, use: { id, model, used } }
// A log that was sent whole is deleted an hour later, and all of them are when the person signs out (lib.mjs dropLogs).
// Every Geniffy add-on has its own transcript.mjs, with the same five things in it for save.mjs: COUNTS, entryOf, reader,
// says and subagentUse. This one is the same file in the Cursor and OpenCode add-ons.
import fs from "node:fs";
import path from "node:path";
import { HOME, safe } from "./lib.mjs";
import { sizeOf } from "./lines.mjs";

export { COUNTS } from "./tool.mjs";   // whether this coding tool says how many tokens an answer used

export const logOf = (session) => path.join(HOME, "sessions", `${safe(session)}.jsonl`);
export const started = (session) => Boolean(session) && sizeOf(logOf(session)) > 0;

// One event, or a few that belong together (a call and what came back). at: when it happened.
export function note(session, { messages = [], ...about }, at = Date.now()) {
  const said = messages.filter(Boolean);
  if (!session || !(said.length || about.use)) return;
  const file = logOf(session);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.appendFileSync(file, `${JSON.stringify({ timestamp: new Date(at).toISOString(), ...about, messages: said })}\n`, { mode: 0o600 });
}

// ── for save.mjs ────────────────────────────────────────────────────────────────────────────────────────
export function entryOf(text) {
  try {
    const e = JSON.parse(text);
    return Array.isArray(e?.messages) ? e : null;
  } catch {
    return null;
  }
}

export const says = (e, words) => e.messages.some((m) => m.role === "assistant" &&
  String(m.content || "").replace(/\s+/g, " ").includes(words));

// A message says when it happened itself where its event tells of more than one moment (a command and its end).
export function reader() {
  const info = {}, done = new Set();
  return {
    info,
    read(e) {
      for (const k of ["version", "model", "branch"]) if (typeof e[k] === "string" && e[k]) info[k] = e[k];
      // one call told of by two hooks is one call
      const call = e.messages.find((m) => m.role === "tool_call" && m.tool_call_id)?.tool_call_id;
      const again = call && done.has(call);
      if (call) done.add(call);
      return { messages: again ? [] : e.messages.map((m) => ({ ...m, time: m.time || e.timestamp })), use: e.use || null };
    },
    open: () => ({}),          // a call and what came back are always one event
  };
}

export const subagentUse = () => ({});
