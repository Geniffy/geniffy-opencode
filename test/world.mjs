// What the OpenCode tests stand on: a stand-in Geniffy, a folder of its own for what the add-on keeps, a sign-in, and a
// stand-in for each version of OpenCode that calls the add-on as the real one does: the same hooks with the same shapes,
// in the same order, and nothing the add-on throws caught.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startFake } from "./fake-geniffy.mjs";

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

// The settings are read when the add-on is imported, so the stand-in Geniffy and the folder come first.
export const fake = await startFake();
export const home = fs.mkdtempSync(path.join(os.tmpdir(), "geniffy-opencode-"));
Object.assign(process.env, { GENIFFY_API_URL: fake.base, GENIFFY_PLUGIN_HOME: home, GENIFFY_NO_BROWSER: "1", GENIFFY_LOGIN_WAIT_MS: "1500" });
delete process.env.GENIFFY_API_KEY;
delete process.env.GENIFFY_EDIT_LINES;
const places = [];

export async function tidy() {
  await fake.close();
  for (const p of [home, ...places]) fs.rmSync(p, { recursive: true, force: true });
}

export const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
export async function until(check, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await pause(25)) if (check()) return true;
  return check();
}

// Signed in, as a sign-in in the browser leaves it.
export function signedIn(scope = "memory:read memory:write") {
  const access = `gnf_at_${Math.random().toString(36).slice(2)}`;
  fake.s.access.set(access, { exp: Date.now() + 3600_000, family: "test" });
  fs.writeFileSync(path.join(home, "credentials.json"), JSON.stringify({
    access_token: access, refresh_token: "gnf_rt_test", client_id: "c", expires_at: Date.now() + 3600_000, scope,
    signed_in_at: new Date().toISOString() }));
}
export const signedOut = () => fs.rmSync(path.join(home, "credentials.json"), { force: true });

// Signs in as a person would, from a terminal: login prints the address, and the "browser" follows it.
export function login() {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, "scripts", "login.mjs")], { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", opened = false;
    child.stdout.on("data", (d) => {
      out += d;
      const m = out.match(/https?:\/\/\S+\/oauth\/authorize\S+/);
      if (m && !opened) {
        opened = true;
        fetch(m[0]).catch(() => {});
      }
    });
    child.on("close", (code) => resolve({ code, out }));
  });
}

// A project's folder, named so, in a git repository with one commit unless plain.
export function project(name, { git = true } = {}) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "oc-")), name);
  places.push(path.dirname(dir));
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "dates.ts"), "export const today = () => new Date();\n");
  if (git) {
    const g = (...args) => execFileSync("git", args, { cwd: dir, stdio: "ignore" });
    g("init", "-q");
    g("-c", "user.name=t", "-c", "user.email=t@example.com", "add", ".");
    g("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "first");
  }
  return fs.realpathSync.native(dir);
}

// Every message the add-on saved, of one session or of all, and the saves themselves
export const saves = (session) => fake.s.remembered.filter((r) => !session || r.session === session);
export const saved = (session) => saves(session).flatMap((r) => r.messages);

export const MODEL = "claude-sonnet-5-5";

// What a project learned before: a fix it proved, an attempt that did not work, and a rule.
const CARD = "Skill: Date tests that fail only on CI in the evening: use the project's clock helper\n" +
  "Use it when: date tests pass on a laptop but fail on CI after 18:30 IST\nSteps:\n" +
  "1. Replace new Date() with clock.today() in src/dates.ts\n2. Run TZ=UTC npm test -- dates\n" +
  "How to check: the date tests pass with TZ=UTC";
export const DATES = { id: 9, only: "dates.test", card: CARD, review: "live",
                       mentions: { files: ["src/dates.ts"], commands: ["TZ=UTC npm test -- dates"], symbols: ["clock.today()"] } };
export const ATTEMPT = { id: 31, review: "live", line: "Tried before and did not work: mocking Date in src/dates.ts, which broke the CI clock.",
                         mentions: { files: ["src/dates.ts"] } };
export const ERROR = "FAIL src/dates.test.ts\n  expected 2026-11-30 received 2026-12-01\n" +
  "  at Object.<anonymous> (src/dates.test.ts:12:5)\nkey sk-" + "ant-abcdefghijklmnop1234 in env";
let last = 0, n = 0;
const now = () => (last = Math.max(last + 1, Date.now()));
const next = (kind) => `${kind}_${String(++n).padStart(8, "0")}`;

// ── OpenCode 1 (1.19) ───────────────────────────────────────────────────────────────────────────────────
// A plugin given by package is loaded from its "./server" export, or by an older OpenCode from its main file; either way
// it is called with { client, directory, worktree } and gives back its hooks. A hook is awaited, one after another, and a
// throw ends what OpenCode was doing; "event" alone is not awaited (here it is, so a test knows when it is done).
export async function openCode1({ dir, repository = dir, version = "1.19.6", main = false, sessions = new Map() }) {
  const plugin = main ? (await import("../index.mjs")).default : (await import("../server.mjs")).default.server;
  const toasts = [];
  const client = {
    tui: { showToast: async ({ body }) => { toasts.push(body); return { data: true }; } },
    session: {
      get: async ({ path: { id } }) => ({ data: structuredClone(sessions.get(id)?.info) }),
      messages: async ({ path: { id }, query }) => {
        const all = sessions.get(id)?.messages || [];
        return { data: structuredClone(query?.limit ? all.slice(-query.limit) : all) };
      },
    },
  };
  const hooks = await plugin({ client, project: { id: "p", worktree: repository }, directory: dir, worktree: repository });
  const config = { mcp: {}, command: {} };
  await hooks.config?.(config);
  const tell = (type, properties) => hooks.event?.({ event: { id: next("evt"), type, properties: structuredClone(properties) } });

  const oc = {
    hooks, config, toasts, sessions,
    said: () => toasts.map((t) => t.message),
    // 0.7: what Geniffy did, in the words of every agent (core/labels.mjs), and everything else it said
    labels: () => toasts.map((t) => t.message).filter((m) => m.startsWith("Geniffy: ")),
    told: () => toasts.map((t) => t.message).filter((m) => !m.startsWith("Geniffy: ")),
    async start({ parentID, fork, upto } = {}) {
      const id = next("ses"), born = now();
      const copied = fork ? structuredClone(sessions.get(fork).messages.slice(0, upto)).map(({ info, parts }) => {
        const was = next("msg");
        return { info: { ...info, id: was, sessionID: id }, parts: parts.map((p) => ({ ...p, id: next("prt"), messageID: was, sessionID: id })) };
      }) : [];
      const info = { id, ...(parentID ? { parentID } : {}), version, directory: dir, title: "New session", time: { created: born, updated: born } };
      sessions.set(id, { info, messages: copied });
      await tell("session.created", { info });
      return id;
    },
    // a prompt as the person typed it: what OpenCode adds to it (a file it read for them) comes as synthetic parts
    async prompt(sessionID, text, { command, extra = [], images = 0 } = {}) {
      const id = next("msg");
      if (command) await hooks["command.execute.before"]?.({ command: command.name, sessionID, arguments: command.arguments }, { parts: [] });
      const message = { id, sessionID, role: "user", time: { created: now() }, agent: "build", model: { providerID: "anthropic", modelID: MODEL } };
      const parts = [{ type: "text", text }, ...extra, ...Array.from({ length: images }, () => ({ type: "file", mime: "image/png", url: "data:image/png;base64,AA==", filename: "shot.png" }))]
        .map((p) => ({ id: next("prt"), messageID: id, sessionID, ...p }));
      await hooks["chat.message"]?.({ sessionID, agent: "build", model: { providerID: "anthropic", modelID: MODEL }, messageID: id }, { message, parts });
      sessions.get(sessionID).messages.push({ info: message, parts });
      return parts;
    },
    // what the system prompt of a call to the model comes to
    async system(sessionID, first = "You are OpenCode, the best coding agent on the planet.") {
      const output = { system: [first] };
      await hooks["experimental.chat.system.transform"]?.({ sessionID, model: { id: MODEL, providerID: "anthropic" } }, output);
      return output.system;
    },
    // One answer of the model: text, and tools it ran ({ tool, args, output, metadata, error, mcp, running }). Resolves to
    // what the agent saw of each tool, and the system prompt the call had.
    async answer(sessionID, items, { tokens = { input: 1200, output: 80, reasoning: 0, cache: { read: 300, write: 0 } }, error, summary, open, model = MODEL, user } = {}) {
      const s = sessions.get(sessionID), system = await oc.system(sessionID), created = now(), id = next("msg"), parts = [], seen = [];
      const parent = user || s.messages.findLast((m) => m.info.role === "user")?.info.id;
      for (const item of items) {
        if (typeof item === "string") {
          parts.push({ type: "text", text: item, time: { start: now(), end: now() } });
          continue;
        }
        if (item.reasoning) {
          parts.push({ type: "reasoning", text: item.reasoning });
          continue;
        }
        const callID = next("call"), args = structuredClone(item.args || {}), start = now();
        await hooks["tool.execute.before"]?.({ tool: item.tool, sessionID, callID }, { args });
        let state;
        if (item.error !== undefined) {
          state = { status: "error", input: args, error: item.error, ...(item.metadata ? { metadata: item.metadata } : {}), time: { start, end: now() } };
          seen.push(null);
        } else if (item.running) {
          state = { status: "running", input: args, time: { start } };
          seen.push(null);
        } else {
          const result = item.mcp ? { title: "", metadata: {}, content: [{ type: "text", text: item.output }] }
            : { title: item.title || item.tool, output: item.output ?? "", metadata: structuredClone(item.metadata || {}) };
          await hooks["tool.execute.after"]?.({ tool: item.tool, sessionID, callID, args }, result);
          state = { status: "completed", input: args, output: item.mcp ? item.output : result.output, metadata: result.metadata, title: result.title, time: { start, end: now() } };
          seen.push(state.output);
        }
        parts.push({ type: "tool", callID, tool: item.tool, state });
      }
      const info = { id, sessionID, role: "assistant", parentID: parent, modelID: model, providerID: "anthropic", mode: "build", cost: 0,
                     time: { created, ...(open ? {} : { completed: now() }) }, tokens, ...(summary ? { summary: true } : {}),
                     ...(error ? { error } : {}), finish: parts.some((p) => p.type === "tool") ? "tool-calls" : "stop" };
      s.messages.push({ info, parts: parts.map((p) => ({ id: next("prt"), messageID: id, sessionID, ...p })) });
      return { seen, system, id };
    },
    // a message OpenCode adds itself, as a prompt that is no one's: how a sub-agent in the background ended
    async note(sessionID, text) {
      const id = next("msg");
      sessions.get(sessionID).messages.push({ info: { id, sessionID, role: "user", time: { created: now() } },
                                             parts: [{ id: next("prt"), messageID: id, sessionID, type: "text", text, synthetic: true }] });
    },
    // "!ls": the person's own command, run without the model
    async own(sessionID, command, output) {
      const id = next("msg"), answer = next("msg"), at = now();
      const s = sessions.get(sessionID);
      s.messages.push({ info: { id, sessionID, role: "user", time: { created: at } },
                        parts: [{ id: next("prt"), messageID: id, sessionID, type: "text", text: "The following tool was executed by the user", synthetic: true }] });
      s.messages.push({ info: { id: answer, sessionID, role: "assistant", parentID: id, modelID: MODEL, time: { created: now(), completed: now() },
                                tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } },
                        parts: [{ id: next("prt"), messageID: answer, sessionID, type: "tool", callID: next("call"), tool: "bash",
                                  state: { status: "completed", input: { command }, output, metadata: { exit: 0 }, time: { start: at, end: now() } } }] });
    },
    idle: (sessionID) => tell("session.idle", { sessionID }),
    close: () => hooks.dispose?.(),
  };
  return oc;
}

// ── OpenCode 2 (2.5) ────────────────────────────────────────────────────────────────────────────────────
// A plugin's "./server" export is { id, setup }, and setup(ctx) is called once for each folder OpenCode works in. Every
// step of a session reaches it as an event, in order, a moment after it happened; its hooks are awaited, and a throw in
// one is fatal. What it gives OpenCode crosses as JSON.
const TOKENS = { input: 1500, output: 90, reasoning: 10, cache: { read: 400, write: 20 } };

function frozen(value) {
  if (value && typeof value === "object") {
    for (const v of Object.values(value)) frozen(v);
    Object.freeze(value);
  }
  return value;
}

export async function openCode2({ dir, repository = dir, version = "2.5.1", workspaceID }) {
  const { default: plugin } = await import("../server.mjs");
  const hooks = {}, commands = new Map(), servers = new Map(), sessions = new Map(), feeds = new Set(), lines = [], requests = [];
  const registered = { dispose: async () => {} };

  function publish(type, data) {
    const event = structuredClone({ id: next("evt"), created: now(), type, data, location: { directory: dir } });
    for (const feed of feeds) feed.push(event);
  }
  function feed(types, signal) {
    const f = { queue: [], handling: false, wake: null, done: false, wanted: new Set(types || []) };
    f.push = (event) => {
      if (f.done || (f.wanted.size && !f.wanted.has(event.type))) return;
      f.queue.push(event);
      f.wake?.();
    };
    const end = () => {
      f.done = true;
      feeds.delete(f);
      f.wake?.();
    };
    feeds.add(f);
    signal?.addEventListener("abort", end, { once: true });
    return {
      [Symbol.asyncIterator]: () => ({
        async next() {
          f.handling = false;
          while (!f.queue.length && !f.done) await new Promise((ok) => { f.wake = ok; });
          f.wake = null;
          if (f.done) return { done: true, value: undefined };
          f.handling = true;
          return { done: false, value: f.queue.shift() };
        },
        async return() {
          end();
          return { done: true, value: undefined };
        },
      }),
    };
  }

  const json = (value) => JSON.parse(JSON.stringify(value));
  const ofSession = (id) => {
    const s = sessions.get(id);
    if (!s) throw new Error(`Session not found: ${id}`);
    return s;
  };
  function enqueue(s, inboxID, item) {
    s.pending.push({ inboxID, item });
    publish("session.inbox.enqueued", { sessionID: s.info.id, inboxID, item });
  }
  function deliver(s) {
    for (const { inboxID, item } of s.pending.splice(0)) {
      s.messages.push({ id: inboxID, type: item.type, ...item.payload });
      publish("session.inbox.delivered", { sessionID: s.info.id, inboxID });
    }
  }
  function begin(s) {
    s.busy = true;
    publish("session.execution.started", { sessionID: s.info.id });
    deliver(s);
  }

  const ctx = {
    app: { name: "opencode", version, channel: "latest" },
    location: { directory: dir, ...(workspaceID ? { workspaceID } : {}), project: { id: "prj_1", directory: repository, canonical: repository } },
    options: {},
    event: { subscribe: ({ types, signal } = {}) => feed(types, signal) },
    session: {
      get: async ({ sessionID }) => json(ofSession(sessionID).info),
      synthetic: async (input) => {
        const asked = json(input), s = ofSession(asked.sessionID);
        lines.push({ ...asked, busy: s.busy });
        enqueue(s, next("msg"), { type: "synthetic", payload: { text: asked.text, description: asked.description, metadata: asked.metadata }, delivery: asked.delivery || "steer" });
        if (asked.resume !== false && !s.busy) begin(s);
        return {};
      },
      hook: async (name, fn) => {
        hooks[`session.${name}`] = fn;
        return registered;
      },
    },
    tool: { hook: async (name, fn) => { hooks[`tool.${name}`] = fn; return registered; } },
    mcp: {
      transform: async (fn) => {
        fn({ list: () => [...servers.entries()], get: (name) => servers.get(name), set: (name, config) => servers.set(name, json(config)),
             update: (name, change) => change(servers.get(name)), remove: (name) => servers.delete(name) });
        return registered;
      },
    },
    command: { transform: async (fn) => { fn({ add: (c) => commands.set(c.name, c) }); return registered; } },
  };

  const oc = {
    hooks, commands, servers, sessions, lines, requests, publish,
    async load(mine = {}) {
      for (const [name, config] of Object.entries(mine)) servers.set(name, config);
      oc.cleanup = await plugin.setup(ctx);
      return oc;
    },
    // every event so far handled
    quiet: () => until(() => [...feeds].every((f) => !f.queue.length && !f.handling)),
    async start({ parentID, directory = dir } = {}) {
      const id = next("ses"), at = now(), location = { directory };
      sessions.set(id, { info: { id, ...(parentID ? { parentID } : {}), projectID: "prj_1", cost: 0, time: { created: at, updated: at }, location },
                         messages: [], pending: [], busy: false });
      publish("session.created", { sessionID: id, projectID: "prj_1", location, ...(parentID ? { parentID } : {}), slug: "s", version });
      return id;
    },
    // A prompt: the "prompt" hook, then it waits in the inbox, and a turn takes it, or the next step of the one under way.
    async prompt(sessionID, text, { files, skills, delivery = "steer" } = {}) {
      const s = ofSession(sessionID), messageID = next("msg");
      const e = { sessionID, messageID, prompt: structuredClone({ text, files, agents: undefined, skills }), metadata: undefined, delivery };
      await hooks["session.prompt"]?.(e);
      const payload = json({ text: e.prompt.text, files: e.prompt.files, skills: e.prompt.skills, metadata: e.metadata });
      enqueue(s, messageID, { type: "user", payload, delivery: e.delivery });
      if (!s.busy) begin(s);
      return messageID;
    },
    // One call to the model and what it did: text, and tools ({ tool, input, content, metadata, error, running }).
    // Resolves to what the agent saw of each tool, the call as the model got it, and the calls' ids.
    async step(sessionID, items, { tokens = TOKENS, model = MODEL, failed } = {}) {
      const s = ofSession(sessionID);
      deliver(s);
      const request = { sessionID, model: { id: model, providerID: "anthropic" }, agent: "build", options: {}, tools: {},
                        system: [{ type: "text", text: "You are OpenCode." }],
                        messages: frozen(s.messages.filter((m) => m.type !== "assistant").map((m) => ({
                          id: m.id, role: "user", content: [{ type: "text", text: m.text }], ...(m.metadata ? { metadata: m.metadata } : {}) }))) };
      await hooks["session.context"]?.(request);
      requests.push(request);
      const assistantMessageID = next("msg"), seen = [], ids = [];
      publish("session.step.started", { sessionID, assistantMessageID, agent: "build", model: { id: model, providerID: "anthropic" }, started: now() });
      let ordinal = 0;
      for (const item of items) {
        if (typeof item === "string") {
          publish("session.text.ended", { sessionID, assistantMessageID, ordinal: ordinal++, text: item });
          continue;
        }
        const id = next("call");
        ids.push(id);
        publish("session.tool.input.started", { sessionID, assistantMessageID, id, name: item.tool });
        publish("session.tool.called", { sessionID, assistantMessageID, id, input: item.input || {}, executed: false });
        if (item.running) {
          seen.push(null);
          continue;
        }
        if (item.error) {
          seen.push(null);
          publish("session.tool.failed", { sessionID, assistantMessageID, id, error: item.error, executed: false,
                                           ...(item.content ? { content: item.content } : {}), ...(item.metadata ? { metadata: item.metadata } : {}) });
          continue;
        }
        const event = { tool: item.tool, codemode: false, sessionID, agent: "build", messageID: assistantMessageID, id, input: structuredClone(item.input || {}),
                        status: "completed", result: { content: structuredClone(item.content), ...(item.metadata ? { metadata: structuredClone(item.metadata) } : {}) } };
        const adapted = { ...event };
        await hooks["tool.execute.after"]?.(adapted);
        if (adapted.status === "completed") event.result = adapted.result;
        seen.push(json(event.result.content));
        publish("session.tool.success", { sessionID, assistantMessageID, id, content: event.result.content, executed: false,
                                          ...(event.result.metadata ? { metadata: event.result.metadata } : {}) });
      }
      publish(failed ? "session.step.failed" : "session.step.ended",
              { sessionID, assistantMessageID, cost: 0, tokens, ...(failed ? { error: failed } : { finish: "stop" }) });
      s.messages.push({ id: assistantMessageID, type: "assistant" });
      return { seen, request, ids };
    },
    // a call that was left running, as it ends
    ended(sessionID, id, { content, metadata, error }) {
      publish(error ? "session.tool.failed" : "session.tool.success", { sessionID, assistantMessageID: "msg_x", id, executed: false,
                                                                         ...(error ? { error } : {}), ...(content ? { content } : {}), ...(metadata ? { metadata } : {}) });
    },
    // the turn ends: "succeeded", "failed" or "interrupted" (with why)
    end(sessionID, outcome = "succeeded", why) {
      ofSession(sessionID).busy = false;
      publish(`session.execution.${outcome}`, { sessionID, ...(outcome === "failed" ? { error: why || { type: "unknown", message: "It broke." } } : {}),
                                               ...(outcome === "interrupted" ? { reason: why || "user" } : {}) });
    },
    // what OpenCode tells the agent itself: how something in the background ended. It starts a turn.
    notify(sessionID, payload) {
      const s = ofSession(sessionID);
      enqueue(s, next("msg"), { type: "synthetic", payload, delivery: "steer" });
      if (!s.busy) begin(s);
    },
    summary(sessionID, tokens = TOKENS) {
      publish("session.compaction.ended", { sessionID, reason: "auto", model: { id: MODEL, providerID: "anthropic" }, text: "The summary.", cost: 0, tokens });
    },
    run: (sessionID, name) => commands.get(name).execute({ sessionID, prompt: { text: "" }, delivery: "steer" }),
    close: () => oc.cleanup?.(),
  };
  return oc;
}
