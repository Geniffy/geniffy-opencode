// Geniffy for OpenCode. Add it to opencode.json ("plugin": ["opencode-geniffy"]) and OpenCode gains:
//   the Geniffy memory tools (the remote MCP server, added to the config unless one named "geniffy" is there);
//   each session's system prompt opening with Geniffy's briefing for this project (where things stand, what is
//     due, the lessons that apply, what happened last time);
//   each finished turn saved to Geniffy whole in the background: what was said, every tool that ran and what came
//     back, secrets removed and long output cut short;
//   "geniffy login", "geniffy status" and the rest, typed in the chat and answered by the plugin.
// The core (scripts/core) is the same in every Geniffy plugin; this file is OpenCode's adapter.
import { canSave, isOwnTool, said, toolCall, toolResult } from "./scripts/core/lib.mjs";
import { command, run } from "./scripts/core/commands.mjs";
import { recall, save, saveMessages } from "./scripts/core/memory.mjs";

// Every export of this module is taken for a plugin, and OpenCode refuses one that is not a function: so
// nothing else here is exported.
const MCP = { type: "remote", url: "https://api.geniffy.com/mcp", enabled: true };

const textOf = (parts) => (parts || []).filter((p) => p?.type === "text" && !p.synthetic).map((p) => p.text || "").join("\n").trim();
const listOf = (res) => (Array.isArray(res) ? res : Array.isArray(res?.data) ? res.data : []);
const HANDLED = "(The Geniffy plugin handled";

// OpenCode's messages as the turn to save: what the person and the agent said, and each tool part with its input
// and, once it finished, its output. Geniffy's own memory tools are left out: what they bring back is the memory.
function turnOf(list) {
  const out = [];
  for (const m of list) {
    const role = m?.info?.role === "user" ? "user" : "assistant";
    const created = m?.info?.time?.created;
    const time = created ? new Date(created).toISOString() : undefined;
    for (const p of m?.parts || []) {
      if (p?.type === "text" && !p.synthetic && p.text && !p.text.startsWith(HANDLED)) {
        const t = said(p.text);
        if (t) out.push({ role, content: t, ...(time ? { time } : {}) });
      } else if (p?.type === "tool" && !isOwnTool(p.tool)) {
        out.push(toolCall(p.tool, p.state?.input, time));
        if (p.state?.status === "completed") out.push(toolResult(p.tool, p.state.output, time));
        else if (p.state?.status === "error") out.push(toolResult(p.tool, p.state.error, time, true));
      }
    }
  }
  return out;
}

export const GeniffyPlugin = async ({ client, directory, worktree }) => {
  const cwd = worktree || directory || process.cwd();
  const notes = new Map(); // sessionID -> the note it opens with, worked out once per session
  const turns = new Map(); // sessionID -> the prompts of the turn under way
  const saved = new Map(); // sessionID -> how many of its messages are saved

  const toast = (message, variant = "info") => client?.tui?.showToast?.({ body: { message, variant } })?.catch?.(() => {});

  return {
    // The memory tools: OpenCode signs in to them itself (opencode mcp auth geniffy).
    config: async (config) => {
      config.mcp = config.mcp || {};
      if (!config.mcp.geniffy) config.mcp.geniffy = { ...MCP };
    },

    "experimental.chat.system.transform": async (input, output) => {
      const id = input?.sessionID;
      if (!id) return;
      if (!notes.has(id)) notes.set(id, recall(cwd).then((r) => r.text, () => ""));
      const note = await notes.get(id);
      if (note) output.system.push(note);
    },

    "chat.message": async (input, output) => {
      const id = input?.sessionID;
      const typed = textOf(output?.parts);
      const name = command(typed);
      if (name) {
        // Answered here: the person sees the answer, and the model is told only to acknowledge it.
        const answer = await run(name, { here: true });
        toast(answer);
        for (const part of output.parts || []) {
          if (part?.type === "text") part.text = "";
        }
        const first = (output.parts || []).find((p) => p?.type === "text");
        const line = `(The Geniffy plugin handled "geniffy ${name}" and showed the person this: ${answer}) ` +
          "Reply with that in one short sentence, and do nothing else.";
        if (first) first.text = line;
        return;
      }
      if (id && typed && canSave()) {
        const turn = turns.get(id) || { prompts: [] };
        turn.prompts.push(typed);
        turns.set(id, turn);
      }
    },

    event: async ({ event }) => {
      if (event?.type !== "session.idle") return;
      const id = event.properties?.sessionID;
      if (!id) return;
      const turn = turns.get(id);
      turns.delete(id);
      let list = null;
      try {
        list = listOf(await client.session.messages({ path: { id } }));
      } catch {}
      if (!list) {
        if (turn) save(turn.prompts, "", cwd, id).catch(() => {});
        return;
      }
      const from = saved.get(id) || 0;
      saved.set(id, list.length);
      if (!canSave()) return; // paused or signed out: what happened meanwhile is never sent, not even later
      // Saved here, without holding OpenCode up: the plugin lives as long as OpenCode does. What fails is sent
      // with the next turn.
      saveMessages(turnOf(list.slice(from)), cwd, id).then((ok) => { if (!ok) saved.set(id, Math.min(saved.get(id) || 0, from)); },
                                                            () => saved.set(id, from));
    },
  };
};

export default GeniffyPlugin;
