// OpenCode 2: the add-on as a setup that OpenCode calls once for each folder it works in. What each moment does is in
// session.mjs, and how this version says things in v2-messages.mjs.
//
//   events                  every step of a session as it happens, in order: written down then, and a turn that is over saved
//   session "prompt"        a prompt, before OpenCode keeps it
//   session "context"       each call to the model: what it is given with a prompt, and the note a session opens with
//   tool "execute.after"    a tool that ended, before the agent sees what came back
//   command, mcp            Geniffy's commands and its memory tools
import path from "node:path";
import { MCP_URL, apiKey } from "./core/lib.mjs";
import { changesInPatch, saidText, toolResult } from "./core/record.mjs";
import { note } from "./core/transcript.mjs";
import { COMMANDS, HANDLED, closing, folderOf, geniffy, handledNote, isGeniffy, keep, safely, within } from "./session.mjs";
import { cameBack, ranTool, textOf, typedIn } from "./v2-messages.mjs";
import { at } from "./words.mjs";

const OURS = "geniffy";                              // how what the add-on put into a session is marked
const FILES = new Set(["read", "edit", "write"]);
const AGAIN_MS = 1000;

// what is done where a session, a prompt or a tool is registered never throws either, and is done at once
const quietly = (fn) => (...given) => {
  try {
    fn(...given);
  } catch {}
};

export async function setup(ctx) {
  const here = ctx.location.directory, dir = folderOf(ctx.location.project?.directory, here), version = ctx.app?.version;
  let servers = ["geniffy"];                         // the MCP servers that are Geniffy's, by name
  const own = (tool) => servers.some((name) => tool.startsWith(`${name}_`) || tool.startsWith(`${name}.`));

  // ── whose session it is ───────────────────────────────────────────────────────────────────────────────
  // A sub-agent works in a session of its own. What it found comes back to the session that asked for it, so only that
  // one is saved, with the tokens of both; and what the project learned is told of once for both.
  const sessions = new Map(), space = ctx.location.workspaceID;
  const isHere = (place) => place?.directory === here && (!space || !place.workspaceID || place.workspaceID === space);
  const learn = (id, { parentID, location }) => keep(sessions, id, { parent: parentID || null, here: isHere(location) }, 2000);

  async function about(id) {
    if (!sessions.has(id)) {
      const info = await within(3000, Promise.resolve(ctx.session.get({ sessionID: id })).catch(() => null));
      if (info) learn(id, info);
    }
    return sessions.get(id) || {};
  }
  async function rootOf(id) {
    let root = id;
    for (let up = 0; up < 10; up += 1) {
      const { parent } = await about(root);
      if (!parent) break;
      root = parent;
    }
    return root;
  }

  // ── a line for the person ─────────────────────────────────────────────────────────────────────────────
  // It is a message of the session that the model never gets (see "context"). One put there while a turn runs would have
  // the model called once more at its end, so it waits until the turn is over.
  const busy = new Set(), waiting = new Map();       // by session: what waits
  const post = safely((sessionID, line) => ctx.session.synthetic({
    sessionID, text: `(The Geniffy plugin showed the person this: ${line})`, description: line.replace(/\s*\n\s*/g, " "),
    metadata: { source: OURS }, resume: false,
  }));
  const say = (id, line) => (busy.has(id) ? waiting.set(id, [waiting.get(id), line].filter(Boolean).join("\n")) : post(id, line));
  const memory = geniffy({ dir, show: (line, _kind, session) => say(session, line), hint: (line, _kind, session) => say(session, line) });
  const canSave = memory.saving;                     // saving into the place this folder saves into

  // ── a session as it happens ───────────────────────────────────────────────────────────────────────────
  // Nothing of it is written down while saving is off, so nothing of that time is ever saved.
  const prompts = new Map();   // by message: one that waits for its turn
  const calls = new Map();     // by call: a tool that is running
  const tasks = new Map();     // what went to the background, by the name it comes back with
  const models = new Map();    // by session: the model that answers
  const turns = new Map();     // by session: { steps, aside }, of the turn under way
  const unsaved = new Set();   // sessions with something written down since their last save

  const write = (id, messages, when) => {
    if (!messages.length) return;
    note(id, { version, model: models.get(id), messages }, when);
    unsaved.add(id);
  };
  const count = (root, id, use, tokens, when) => {
    const t = tokens || {}, used = { input: t.input, cache_read: t.cache?.read, cache_write: t.cache?.write,
                                     output: (t.output || 0) + (t.reasoning || 0) };
    const model = models.get(id);
    if (model && Object.values(used).some((n) => n > 0)) note(root, { version, use: { id: use, model, used } }, when);
  };

  // The answer to a Geniffy command typed as a prompt is a sentence about that, and is left out. What the agent says
  // while it works at something is not, nor what it says once it runs a tool after all.
  const turnOf = (id) => turns.get(id) || keep(turns, id, { steps: 0, aside: null });
  const bringBack = (id) => {
    const turn = turnOf(id);
    for (const [messages, when] of turn.aside || []) write(id, messages, when);
    turn.aside = null;
  };

  const over = (event) => async ({ id, root }) => {
    busy.delete(id);
    turns.delete(id);
    if (waiting.has(id)) post(id, waiting.get(id));
    waiting.delete(id);
    if (id === root && unsaved.delete(id) && canSave()) await memory.over(id, event);
  };

  // Each as { id, root, data, when, uid }: the session, the one that asked for it (or itself), and the event's own data,
  // time and name. said: only in a session of the person's own, and only while saving is on.
  const said = (fn) => (e) => (e.id === e.root && canSave() ? fn(e) : undefined);
  const callOf = ({ id, data }) => `${id} ${data.id}`;

  const ended = said((e) => {
    const call = calls.get(callOf(e)), { data, when } = e;
    if (!call?.at || own(call.name)) return;
    const { messages, task } = ranTool(call, { ...data, at: when }, { dir, own });
    if (task) keep(tasks, task, { id: call.id, name: call.name, input: call.input });
    write(e.id, messages, when);
  });
  const toolOver = (e) => {
    ended(e);
    calls.delete(callOf(e));
  };
  const stepOver = (e) => {
    if (e.id === e.root) turnOf(e.id).aside = null;
    if (canSave()) count(e.root, e.id, e.uid, e.data.tokens, e.when);
  };
  const summed = (e) => {
    if (e.data.model?.id) keep(models, e.id, e.data.model.id);
    if (canSave()) count(e.root, e.id, e.uid, e.data.tokens, e.when);
  };

  const ON = {
    "session.created": () => {},                     // learned of already, before any of these is called
    "session.moved": () => {},
    "session.inbox.enqueued": said(({ data }) => {
      const { type, payload = {} } = data.item || {};
      if (type !== "user" && type !== "synthetic") return;
      const { text, files, skills, metadata } = payload;
      keep(prompts, data.inboxID, { type, text, skills, metadata, files: files?.map(({ mime }) => ({ mime })) });
    }),
    "session.inbox.cancelled": ({ data }) => prompts.delete(data.inboxID),
    "session.inbox.delivered": said(({ id, data, when }) => {
      const item = prompts.get(data.inboxID);
      prompts.delete(data.inboxID);
      if (!item) return;
      if (item.type === "user") {
        if (!String(item.metadata?.[OURS] || "").startsWith(HANDLED)) {
          const words = typedIn(item);
          if (words) write(id, [{ role: "user", content: words, ...at(when) }], when);
        } else if (!turnOf(id).steps) turnOf(id).aside = [];
        return;
      }
      const { task, text, failed } = cameBack(item), call = tasks.get(task);
      if (call) write(id, [{ ...toolResult({ ...call, output: text, failed }), ...at(when) }], when);
    }),
    "session.skill.activated": said(({ id, data, when }) => write(id, [{ role: "user", content: `/${data.name}`, ...at(when) }], when)),
    "session.step.started": ({ id, data }) => {
      if (data.model?.id) keep(models, id, data.model.id);
      turnOf(id).steps += 1;
    },
    "session.step.ended": stepOver,
    "session.step.failed": stepOver,
    "session.text.ended": said(({ id, data, when }) => {
      const words = saidText(data.text), { aside } = turnOf(id);
      if (!words) return;
      const messages = [{ role: "assistant", content: words, ...at(when) }];
      if (aside) aside.push([messages, when]);
      else write(id, messages, when);
    }),
    "session.tool.input.started": said((e) => void keep(calls, callOf(e), { id: e.data.id, name: e.data.name })),
    "session.tool.called": said((e) => {
      const call = calls.get(callOf(e));
      if (call) Object.assign(call, { input: e.data.input, at: e.when });
      bringBack(e.id);
    }),
    "session.tool.success": toolOver,
    "session.tool.failed": toolOver,
    "session.compaction.ended": summed,
    "session.compaction.failed": summed,
    "session.execution.started": ({ id }) => {
      busy.add(id);
      turns.delete(id);
    },
    "session.execution.succeeded": over("Stop"),
    "session.execution.failed": over("StopFailure"),
    "session.execution.interrupted": (e) => over(e.data.reason === "user" ? "StopFailure" : "SessionEnd")(e),
  };

  const happened = safely(async ({ id: uid, created, type, data }) => {
    const id = data?.sessionID;
    if (!id || !ON[type]) return;
    if (type === "session.created") learn(id, data);
    if (type === "session.moved") sessions.delete(id);
    if ((await about(id)).here) await ON[type]({ id, root: await rootOf(id), data, uid, when: Number(created) || Date.now() });
    else if (unsaved.delete(id) && canSave()) await memory.over(id, "SessionEnd");   // gone to another folder: this much was done here
  });

  const closed = new AbortController();
  async function follow() {
    while (!closed.signal.aborted) {
      try {
        for await (const event of ctx.event.subscribe({ types: Object.keys(ON), signal: closed.signal })) await happened(event);
        return;
      } catch {
        await new Promise((ok) => { setTimeout(ok, AGAIN_MS).unref?.(); });
      }
    }
  }
  follow();                                          // first, so it hears of the first prompt

  // ── what the agent is told ────────────────────────────────────────────────────────────────────────────
  // What bears on a prompt is kept with it, beside what the person typed, so every later call to the model has it too. The
  // screen does not show it.
  const asked = async (e) => {
    const id = e.sessionID;
    if ((await rootOf(id)) !== id) return;           // the task a sub-agent was given
    busy.add(id);
    const told = await memory.asked(id, String(e.prompt?.text || ""));
    const text = told?.answer ? handledNote(told) : told?.text;
    if (text) e.metadata = { ...e.metadata, [OURS]: text };
  };

  const given = (message) => {
    const text = message.metadata?.[OURS];
    return typeof text === "string" && text ? { ...message, content: [...message.content, { type: "text", text }] } : message;
  };
  const asking = async (e) => {
    e.messages = e.messages.filter((m) => m.metadata?.source !== OURS).map(given);
    const text = await within(15_000, rootOf(e.sessionID).then(memory.noteFor));
    if (text) e.system.push({ type: "text", text });
  };

  async function toAdd({ tool, sessionID, id, input, result }) {
    const how = result.metadata || {};
    if (tool === "shell") {
      // one that still runs, or that its time, the person or the computer stopped, neither passed nor failed
      if (how.status === "running" || how.timeout || how.signal || how.killed) return null;
      return memory.ran(await rootOf(sessionID), { command: String(input?.command ?? ""), output: textOf(result.content), code: how.exit, call: id });
    }
    const files = FILES.has(tool) ? [input?.path] : tool === "patch" ? changesInPatch(input?.patchText).map((c) => c.path) : [];
    const named = files.filter((f) => typeof f === "string" && f).map((f) => path.resolve(here, f));
    return named.length ? memory.opened(await rootOf(sessionID), named) : null;
  }
  const ran = async (e) => {
    if (e.codemode || e.status !== "completed" || !Array.isArray(e.result?.content)) return;
    const text = await toAdd(e);
    if (text) e.result = { ...e.result, content: [...e.result.content, { type: "text", text }] };
  };

  // ── put in place, each by itself: what a later OpenCode has no place for costs only itself ────────────
  const inPlace = (fn) => Promise.resolve().then(fn).catch(() => {});
  await inPlace(() => ctx.session.hook("prompt", safely(asked)));
  await inPlace(() => ctx.session.hook("context", safely(asking)));
  await inPlace(() => ctx.tool.hook("execute.after", safely(ran)));
  await inPlace(() => ctx.mcp.transform(quietly((editor) => {
    const mine = editor.list().filter(([, server]) => isGeniffy(server)).map(([name]) => name);
    if (!mine.length && !editor.get("geniffy")) {
      // OpenCode signs in to the memory tools itself (opencode mcp auth geniffy); a key is used instead where there is one
      editor.set("geniffy", { type: "remote", url: MCP_URL, codemode: false,
                              ...(apiKey() ? { headers: { Authorization: `Bearer ${apiKey()}` }, oauth: false } : {}) });
      mine.push("geniffy");
    }
    servers = mine.map((name) => name.replace(/[^a-zA-Z0-9_-]/g, "_"));
  })));
  await inPlace(() => ctx.command.transform(quietly((editor) => {
    for (const [name, description] of Object.entries(COMMANDS)) {
      editor.add({ name: `geniffy-${name}`, description,
                   execute: safely(async ({ sessionID }) => void say(sessionID, await memory.done(sessionID, name))) });
    }
  })));

  // OpenCode closes: what a turn under way came to so far is saved too
  return safely(async () => {
    closed.abort();
    const when = Date.now();
    for (const [key, call] of calls) {
      const id = key.slice(0, -call.id.length - 1);
      if (!call.at || own(call.name) || !canSave()) continue;
      write(id, ranTool(call, { error: { type: "aborted" }, at: when }, { dir, own }).messages, when);
    }
    for (const id of unsaved) if (canSave()) await memory.over(id, "SessionEnd");
    await closing();
  });
}
