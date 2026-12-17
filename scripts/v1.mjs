// OpenCode 1: the add-on as a function that gives OpenCode its hooks. What each does is in session.mjs, and how this
// version's messages are read in v1-messages.mjs.
//
//   config                                adds Geniffy's memory tools and its commands to the person's own settings
//   chat.message                          a prompt, before the agent gets it
//   experimental.chat.system.transform    the system prompt of each call to the model
//   tool.execute.after                    a tool that ended, before the agent sees what came back
//   event                                 a session began, changed or went quiet: a quiet one has its turn over
//   dispose                               OpenCode closes
import path from "node:path";
import { MCP_URL, apiKey } from "./core/lib.mjs";
import { changesInPatch } from "./core/record.mjs";
import { note } from "./core/transcript.mjs";
import {
  COMMANDS, closing, dropMark, folderOf, geniffy, handledNote, isGeniffy, keep, markOf, safely, setMark, withAdded, within,
} from "./session.mjs";
import { endOf, linesOf, typedIn, unread } from "./v1-messages.mjs";

const SHELL = new Set(["bash", "shell"]), FILES = new Set(["read", "edit", "write", "multiedit"]);
// the calls OpenCode makes for itself: a session's title, the summary of a long one, what it did as a pull request
const NOT_THE_AGENT = /^(?:You are a title generator|You are an? (?:anchored )?context summarization|You are a helpful AI assistant tasked with summarizing|Summarize what was done in this conversation)/;
const PAGE = 100;   // so many messages are asked for first: nearly always the turn and more

const dataOf = (answer) => answer?.data ?? answer;

export async function server({ client, directory, worktree }) {
  const here = directory || process.cwd(), dir = folderOf(worktree, directory);
  const show = safely(async (message, variant = "info") =>
    client?.tui?.showToast?.({ body: { message, variant, ...(message.length > 90 ? { duration: 12_000 } : {}) } }));
  const memory = geniffy({ dir, show, hint: show });
  const canSave = memory.saving;                    // saving into the place this folder saves into
  let servers = ["geniffy"];                        // the MCP servers that are Geniffy's, by name
  const own = (tool) => servers.some((name) => tool.startsWith(`${name}_`));

  const typing = new Map();    // by session: the command being run, as the person typed it
  const typed = new Map();     // by message: the same, once the message is there
  const commands = new Map();  // by call: the command it runs, for an OpenCode that does not say it afterwards
  const tasks = new Map();     // sub-agents in the background (v1-messages.mjs)
  const busy = new Set();      // sessions with a turn under way

  // ── whose session it is ───────────────────────────────────────────────────────────────────────────────
  // A sub-agent works in a session of its own. What it found comes back to the session that asked for it, so only that
  // one is saved, with the tokens of both; and what the project learned is told of once for both.
  const sessions = new Map();
  const learn = (info) => info?.id && info.time?.created && keep(sessions, info.id, { parent: info.parentID || null, born: info.time.created, version: info.version }, 2000);

  async function about(id) {
    if (!sessions.has(id)) learn(dataOf(await within(3000, Promise.resolve(client.session.get({ path: { id } })).catch(() => null))));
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

  // ── a turn that is over ───────────────────────────────────────────────────────────────────────────────
  async function messagesOf(id, mark, born) {
    const ask = async (limit) => {
      const list = dataOf(await client.session.messages({ path: { id }, ...(limit ? { query: { limit } } : {}) }));
      return Array.isArray(list) ? list : [];
    };
    const list = await ask(PAGE);
    const whole = list.length < PAGE || list.some((m) => m?.info?.id === mark.id);
    return unread(whole ? list : await ask(0), mark, born);
  }

  async function turnOver(id, closed) {
    busy.delete(id);
    const root = await rootOf(id), mark = markOf(id);
    if (!canSave()) return dropMark(id);            // what is said while saving is off is never saved, not even later
    if (!mark || (root !== id && !markOf(root))) return undefined;
    const { born, version } = await about(id), list = await messagesOf(id, mark, born);
    if (!list.length) return undefined;
    for (const { at, messages, model, use } of linesOf(list, { dir, own, typed, tasks })) {
      if (root === id) note(id, { version, model, messages, use }, at);
      else note(root, { use }, at);
    }
    const last = list.at(-1).info;
    setMark(id, { id: last.id, at: last.time?.created || 0, read: true });
    if (root === id) await memory.over(id, closed ? "SessionEnd" : endOf(list));
    return undefined;
  }

  // one after another: a sub-agent's tokens are written down before the turn that asked for it is saved
  let line = Promise.resolve();
  const over = (id, closed = false) => {
    line = line.then(() => turnOver(id, closed)).catch(() => {});
    return line;
  };

  // ── a tool that ended ─────────────────────────────────────────────────────────────────────────────────
  async function toAdd({ tool, sessionID, callID, args }, { output, metadata }) {
    if (SHELL.has(tool)) {
      if (metadata?.exit === null) return null;     // stopped, by the person or its time: it neither passed nor failed
      return memory.ran(await rootOf(sessionID), { command: args?.command ?? commands.get(callID) ?? "", output, code: metadata?.exit, call: callID });
    }
    const files = FILES.has(tool) ? [args?.filePath] : tool === "apply_patch" ? changesInPatch(args?.patchText).map((c) => c.path) : [];
    const named = files.filter((f) => typeof f === "string" && f).map((f) => path.resolve(here, f));
    return named.length ? memory.opened(await rootOf(sessionID), named) : null;
  }

  return {
    config: safely(async (config) => {
      const all = (config.mcp ??= {}), mine = Object.keys(all).filter((name) => isGeniffy(all[name]));
      if (!mine.length && !all.geniffy) {
        // OpenCode signs in to the memory tools itself (opencode mcp auth geniffy); a key is used instead where there is one
        all.geniffy = { type: "remote", url: MCP_URL, enabled: true, ...(apiKey() ? { headers: { Authorization: `Bearer ${apiKey()}` }, oauth: false } : {}) };
        mine.push("geniffy");
      }
      servers = mine.map((name) => name.replace(/[^a-zA-Z0-9_-]/g, "_"));
      const listed = (config.command ??= {});
      for (const [name, description] of Object.entries(COMMANDS)) listed[`geniffy-${name}`] ??= { template: `geniffy ${name}`, description };
    }),

    "command.execute.before": safely(async ({ command, sessionID, arguments: words }) => {
      keep(typing, sessionID, `/${command} ${String(words || "").trim()}`.trim());
    }),

    "chat.message": safely(async ({ sessionID }, { message, parts }) => {
      const command = typing.get(sessionID), prompt = typedIn(parts);
      typing.delete(sessionID);
      if ((await rootOf(sessionID)) !== sessionID) return;             // the task a sub-agent was given
      busy.add(sessionID);
      if (command && message?.id) keep(typed, message.id, command);
      if (!canSave()) dropMark(sessionID);
      else if (!markOf(sessionID)) setMark(sessionID, { id: message?.id || "", at: message?.time?.created || Date.now(), read: false });
      const told = await memory.asked(sessionID, prompt, command);
      if (told?.answer) show(told.answer);
      const text = told?.answer ? handledNote(told) : told?.text;
      // beside what the person typed: the model gets it, and the screen does not show it
      const after = parts.map((p) => p.id).filter(Boolean).sort().at(-1);
      if (text && after) parts.push({ id: `${after}z`, messageID: message.id, sessionID, type: "text", synthetic: true, text });
    }),

    "experimental.chat.system.transform": safely(async ({ sessionID }, { system }) => {
      if (!sessionID || NOT_THE_AGENT.test(String(system[0] || "").trim())) return;
      const text = await within(15_000, rootOf(sessionID).then(memory.noteFor));
      if (text) system.push(text);
    }),

    "tool.execute.before": safely(async ({ tool, callID }, { args }) => {
      if (SHELL.has(tool) && callID) keep(commands, callID, String(args?.command ?? ""));
    }),

    "tool.execute.after": safely(async (input, output) => {
      if (typeof output?.output !== "string") return;                  // an MCP server's tool
      const text = await toAdd(input, output);
      commands.delete(input.callID);
      if (text) output.output = withAdded(output.output, text);
    }),

    event: safely(async ({ event }) => {
      const { sessionID, info } = event?.properties || {};
      if (event.type === "session.created" || event.type === "session.updated") learn(info);
      if (event.type === "session.created" && info?.id && canSave()) setMark(info.id, { id: "", at: 0, read: false });
      if (event.type === "session.idle" && sessionID) await over(sessionID);
    }),

    // what a turn under way came to so far is saved too
    dispose: safely(async () => {
      for (const id of busy) over(id, true);
      await within(10_000, line);
      await closing();
    }),
  };
}
