// Shared by every script of the add-on: where its files live, the sign-in, calls to the Geniffy memory tools, and which
// project a session is in. The same file in the Cursor, Codex and OpenCode add-ons. Node 18 or later, no dependencies.
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { alone, read, remove, take, write } from "./files.mjs";
import { scrub } from "./scrub.mjs";
import { INSIDE, MANIFEST, SIGN_IN, TOOL, TOOL_NAME } from "./tool.mjs";

export { INSIDE, scrub, SIGN_IN, TOOL, TOOL_NAME };

// The add-on's own version, as its manifest says it.
export function addonVersion() {
  try {
    return String(JSON.parse(fs.readFileSync(new URL(MANIFEST, import.meta.url), "utf8")).version || "");
  } catch {
    return "";
  }
}

// Said with every read of what the project learned: a rule or a skill kept to one coding tool reaches that tool, and
// the Sessions page shows what this session was given.
export const asking = (session) => ({ tool: TOOL, ...(session ? { session: String(session).slice(0, 200) } : {}) });

export const API = (process.env.GENIFFY_API_URL || "https://api.geniffy.com").replace(/\/+$/, "");
export const MCP_URL = `${API}/mcp`;
export const SCOPES = "memory:read memory:write";
const PROTOCOL = "2025-11-25";

// Everything the add-on keeps on this computer, in one folder of its own.
export const HOME = process.env.GENIFFY_PLUGIN_HOME || path.join(os.homedir(), ".geniffy", TOOL);
const file = (name) => path.join(HOME, name);
// a session or a project as the name of a file
export const safe = (name) => String(name || "unknown").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 120);

// ── files ───────────────────────────────────────────────────────────────────────────────────────────────
export const readJson = (name) => read(file(name));
export const writeJson = (name, value) => write(file(name), value);
export const removeFile = (name) => remove(file(name));

// Cleared out as they get old: what a turn that never finished left behind, and what a session was handed, warned about
// or told, after a couple of days; where a session's saves stopped, after a year, so a session opened again months later
// is not saved a second time. A save still waiting (*.job.json) is outbox.mjs's to send or to let go.
const HOUR = 3600_000, DAY = 24 * HOUR;
export function sweepTurns(olderThanMs = 2 * DAY) {
  dropLogs((quiet, sent) => quiet > 8 * DAY || (sent && quiet > HOUR));
  for (const [dir, age] of [["turns", olderThanMs], ["warned", olderThanMs], ["handed", olderThanMs], ["recalled", olderThanMs],
                            ["locks", olderThanMs], ["cursors", 365 * DAY], ["heads", 365 * DAY], ["seen", 365 * DAY]]) {
    try {
      for (const f of fs.readdirSync(file(dir))) {
        if (f.endsWith(".job.json")) continue;
        const p = path.join(file(dir), f);
        if (Date.now() - fs.statSync(p).mtimeMs > age) remove(p);
      }
    } catch {}
  }
}

// What the add-on writes down of a session itself, where its coding tool keeps no file an add-on may read
// (transcript.mjs). Once all of it was sent it goes, and one with something unsent stays as long as a save may wait. The
// place its last save stopped goes with it: kept alone, that place would hide the start of the session's next log.
export function dropLogs(when = () => true) {
  let logs = [];
  try {
    logs = fs.readdirSync(file("sessions")).filter((f) => f.endsWith(".jsonl"));
  } catch {}
  for (const f of logs) {
    try {
      const cursor = path.join("cursors", f.replace(/l$/, ""));
      const { size, mtimeMs } = fs.statSync(path.join(file("sessions"), f));
      if (!when(Date.now() - mtimeMs, (readJson(cursor)?.bytes || 0) >= size)) continue;
      removeFile(path.join("sessions", f));
      removeFile(cursor);
    } catch {}
  }
}

export const state = () => readJson("state.json") || {};
// One change after another, so a save that ends as someone pauses never writes over the pause.
export const setState = (patch) => alone(file("locks/state"), () => writeJson("state.json", { ...state(), ...patch }));

// ── the sign-in ─────────────────────────────────────────────────────────────────────────────────────────
export class NotSignedIn extends Error {
  constructor() {
    super(`Not signed in to Geniffy: ${SIGN_IN}.`);
    this.name = "NotSignedIn";
  }
}

// On a server or in CI there is no browser: a key from the Geniffy app works instead of a sign-in, and is used first.
export const apiKey = () => (process.env.GENIFFY_API_KEY || "").trim();

export const credentials = () => (apiKey() ? { api_key: true, scope: SCOPES } : readJson("credentials.json"));

// Saving needs a sign-in that allowed it, and saving not paused.
export const canSave = () => {
  const creds = credentials();
  return Boolean(creds && String(creds.scope || "").includes("memory:write") && !state().paused);
};

let metadata;
export async function discover() {
  if (!metadata) {
    const res = await fetchWithin(`${API}/.well-known/oauth-authorization-server`, {}, 8000);
    if (!res.ok) throw new Error(`Geniffy's sign-in is not reachable (HTTP ${res.status}).`);
    metadata = await res.json();
  }
  return metadata;
}

export function pkce() {
  const verifier = randomBytes(48).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

// A refresh token works once: Geniffy treats a second use as theft and ends the sign-in. Several hooks can
// need a fresh token at the same moment, so a refresh happens under a lock, and whoever gets the lock second
// finds the token already refreshed.
async function withLock(fn) {
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
  const lock = file("refresh.lock");
  const deadline = Date.now() + 8000;
  while (!take(lock)) {
    try {
      if (Date.now() - fs.statSync(lock).mtimeMs > 20000) remove(lock);
    } catch {}
    if (Date.now() > deadline) return null;
    await new Promise((r) => setTimeout(r, 100));
  }
  try {
    return await fn();
  } finally {
    remove(lock);
  }
}

const FRESH_FOR_MS = 60_000;

// A token that works for at least another minute, refreshed if it needs to be; null when signed out.
export async function accessToken({ force = false } = {}) {
  if (apiKey()) return apiKey();
  let creds = credentials();
  if (!creds) return null;
  if (!force && creds.expires_at - Date.now() > FRESH_FOR_MS) return creds.access_token;
  const seen = creds.access_token;
  return withLock(async () => {
    creds = credentials();
    if (!creds) return null;
    if (creds.access_token !== seen || (!force && creds.expires_at - Date.now() > FRESH_FOR_MS)) {
      return creds.access_token; // another process refreshed while this one waited
    }
    const meta = await discover();
    const res = await fetchWithin(meta.token_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: creds.refresh_token,
                                  client_id: creds.client_id, resource: MCP_URL }),
    }, 8000);
    if (!res.ok) {
      // Only a refusal of the refresh token itself means the sign-in is over; anything else may pass.
      const body = await res.json().catch(() => ({}));
      if (body.error === "invalid_grant" || body.error === "invalid_client") removeFile("credentials.json");
      return null;
    }
    const t = await res.json();
    writeJson("credentials.json", { ...creds, access_token: t.access_token, refresh_token: t.refresh_token || creds.refresh_token,
                                    expires_at: Date.now() + (t.expires_in || 3600) * 1000, scope: t.scope || creds.scope });
    return t.access_token;
  });
}

// ── the memory tools ────────────────────────────────────────────────────────────────────────────────────
export class ToolError extends Error {
  name = "ToolError";
}

// Two things no memory can hold, as JSON spells them: a zero byte (some programs print them) and half an emoji (a long
// output cut through one). Either would have the whole call refused, and a save refused again every time it is sent. An
// escaped backslash is stepped over, so "\\u0000" in someone's code stays, and JSON.stringify writes a whole emoji as it is.
const keepable = (json) => json.replace(/(\\\\)|\\u(?:0000|d[89a-f][0-9a-f]{2})/gi, "$1");

async function rpc(token, method, params, timeoutMs) {
  return fetchWithin(MCP_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream",
               "MCP-Protocol-Version": PROTOCOL, Authorization: `Bearer ${token}` },
    body: keepable(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })),
  }, timeoutMs);
}

// One JSON-RPC call to Geniffy's MCP server with this computer's sign-in, retried once with a fresh token
// when the server says the token is no longer good.
export async function call(method, params = {}, { timeoutMs = 15000 } = {}) {
  let token = await accessToken();
  if (!token) throw new NotSignedIn();
  let res = await rpc(token, method, params, timeoutMs);
  if (res.status === 401) {
    token = await accessToken({ force: true });
    if (!token) throw new NotSignedIn();
    res = await rpc(token, method, params, timeoutMs);
    if (res.status === 401) throw new NotSignedIn();
  }
  const body = await res.json().catch(() => null);
  if (!res.ok || !body) throw new ToolError(`Geniffy answered HTTP ${res.status}.`);
  if (body.error) throw new ToolError(body.error.message || "Geniffy refused the call.");
  return body.result;
}

export async function tool(name, args = {}, opts) {
  const result = await call("tools/call", { name, arguments: args }, opts);
  if (result.isError) throw new ToolError(result.content?.[0]?.text || `${name} failed.`);
  return result.structuredContent ?? JSON.parse(result.content?.[0]?.text || "{}");
}

export async function fetchWithin(url, init, ms) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctl.signal });
  } finally {
    clearTimeout(timer);
  }
}

// ── one exchange, without the session's file ─────────────────────────────────────────────────────────────
// Where a session leaves no file to read (codex exec --ephemeral), a turn is its prompts and the agent's last words:
// code blocks left out (code lives in the repository, and a memory is for what was decided), secrets removed, and each
// side kept short.
const PER_SIDE = 4000;

function tidy(text) {
  const prose = String(text || "").replace(/```[\s\S]*?(?:```|$)/g, "[code left out]");
  const clean = scrub(prose).replace(/\n{3,}/g, "\n\n").trim();
  return clean.length > PER_SIDE ? `${clean.slice(0, PER_SIDE - 1).trimEnd()}…` : clean;
}

// The conversation to save for one turn, or null when there is nothing worth a memory.
export function exchange(prompts, reply) {
  const said = prompts.map(tidy).filter(Boolean).join("\n\n");
  const answer = tidy(reply);
  if (!said || said.replace(/\[code left out\]|\[secret removed\]/g, "").trim().length < 12) return null;
  const messages = [{ role: "user", content: said }];
  if (answer) messages.push({ role: "assistant", content: answer });
  return messages;
}

// ── the session and its project ─────────────────────────────────────────────────────────────────────────
// Where a session's last save stopped: { bytes, time, ids, open, subs, partly, after }. after: nothing at or before this
// moment is ever sent (it happened while saving was paused, or in a folder nobody trusted).
const cursorFile = (session) => path.join("cursors", `${safe(session)}.json`);
export const cursorOf = (session) => readJson(cursorFile(session));
// since: what the place read as when this save began. One moved further meanwhile (saving was paused) stays there.
export function keepCursor(session, patch, since) {
  const { line, ...was } = cursorOf(session) || {};   // line: how an add-on from before 0.5 kept its place
  const moved = since !== undefined && was.at !== since && was.bytes > patch.bytes;
  const next = { ...was, ...patch, ...(moved ? { bytes: was.bytes } : {}), at: new Date().toISOString() };
  writeJson(cursorFile(session), next);
  return next;
}

// The commit the folder was on when the session last looked, { head, at }, so the next save can say which are new.
const headFile = (session) => path.join("heads", `${safe(session)}.json`);
export const sessionHead = (session) => readJson(headFile(session));
export const setSessionHead = (session, head, at = new Date().toISOString()) => writeJson(headFile(session), { head, at });

// The project's name: its folder's. A git worktree works on the same project as the folder it was made from, so it
// learns from it and teaches it.
export function projectName(dir) {
  const full = path.resolve(dir || process.cwd());
  return path.basename(madeFrom(full) || full) || "a project";
}

// a linked worktree's .git is a file that says where the repository is: "gitdir: /work/app/.git/worktrees/brave-fox"
function madeFrom(dir) {
  try {
    const at = /^gitdir:\s*(.+?)[\\/]\.git[\\/]worktrees[\\/]/.exec(fs.readFileSync(path.join(dir, ".git"), "utf8"));
    return at && path.resolve(dir, at[1]);
  } catch {
    return null;
  }
}

// ── hooks ───────────────────────────────────────────────────────────────────────────────────────────────
export async function hookInput() {
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  try {
    return JSON.parse(raw.replace(/^﻿/, "") || "{}");   // PowerShell may put a mark before what it pipes
  } catch {
    return {};
  }
}

export function reply(obj) {
  process.stdout.write(JSON.stringify(obj));
}

// A session's prompts wait here until the agent finishes the turn they belong to.
export const turnFile = (session) => path.join("turns", `${safe(session)}.json`);

// Each save waits here as a job until it is done (outbox.mjs, save.mjs). Its name says whose it is and since when.
export const jobFile = (session) => path.join("turns", `${safe(session)}.${Date.now()}-${process.pid}.job.json`);
export const jobSince = (name) => Number(/\.(\d+)-\d+\.job\.json$/.exec(name)?.[1]) || 0;
export function jobs() {
  try {
    return fs.readdirSync(file("turns")).filter((f) => f.endsWith(".job.json")).map((f) => path.join("turns", f));
  } catch {
    return [];
  }
}
export const jobsWaiting = (session) => jobs().filter((f) => path.basename(f).startsWith(`${safe(session)}.`)).length;
