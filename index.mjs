// Geniffy for OpenCode. Add it to opencode.json ("plugin": ["opencode-geniffy"]) and OpenCode gains:
//   the Geniffy memory tools (the remote MCP server, added to the config unless one named "geniffy" is there);
//   each session's system prompt opening with Geniffy's briefing for this project (where things stand, what is
//     due, the lessons that apply, what happened last time);
//   each finished turn saved to Geniffy whole in the background: what was said, every tool that ran and what came
//     back, secrets removed and long output cut short;
//   "geniffy login", "geniffy status" and the rest, typed in the chat and answered by the plugin;
//   skills (0.4): the moment a shell command fails, the fix this project learned for that error in an earlier
//     session, with its steps and how to check it, added to what the agent sees of the command's result; after a
//     command passes, Geniffy told whether a fix it handed out helped; and before each session, every skill checked
//     against the code on disk, so a skill for code that has gone is never handed out.
// The core (scripts/core) is the same in every Geniffy plugin; this file is OpenCode's adapter.
import { canSave, isOwnTool, projectName, said, toolCall, toolResult } from "./scripts/core/lib.mjs";
import { command, run } from "./scripts/core/commands.mjs";
import { recall, save, saveMessages } from "./scripts/core/memory.mjs";
import { checkSkills, onFailure, onSuccess, readsFailed } from "./scripts/core/skills.mjs";

// Every export of this module is taken for a plugin, and OpenCode refuses one that is not a function: so
// nothing else here is exported.
const MCP = { type: "remote", url: "https://api.geniffy.com/mcp", enabled: true };

const textOf = (parts) => (parts || []).filter((p) => p?.type === "text" && !p.synthetic).map((p) => p.text || "").join("\n").trim();
const listOf = (res) => (Array.isArray(res) ? res : Array.isArray(res?.data) ? res.data : []);
const HANDLED = "(The Geniffy plugin handled";
const SHELL = new Set(["bash", "shell"]);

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
  const commands = new Map(); // callID -> the shell command it runs, from before it runs to after
  const project = projectName(cwd);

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
      // Each skill is checked against the code on disk first (a few seconds at most), then the briefing is read.
      if (!notes.has(id)) {
        notes.set(id, checkSkills(project, cwd).catch(() => null).then(() => recall(cwd)).then((r) => r.text, () => ""));
      }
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

    // Skills: the command is noted before it runs, and its result read after.
    "tool.execute.before": async (input, output) => {
      if (SHELL.has(String(input?.tool || "")) && input?.callID) {
        commands.set(input.callID, String(output?.args?.command ?? ""));
        if (commands.size > 500) commands.delete(commands.keys().next().value);
      }
    },

    "tool.execute.after": async (input, output) => {
      if (!SHELL.has(String(input?.tool || ""))) return;
      const call = input?.callID;
      const cmd = String(input?.args?.command ?? commands.get(call) ?? "");
      commands.delete(call);
      const text = String(output?.output ?? output?.metadata?.output ?? "");
      const exit = output?.metadata?.exit;
      // A command that ended above zero failed; one piped through tail ends at zero, so its output is read too.
      const failed = (Number.isInteger(exit) && exit !== 0) || readsFailed(text);
      try {
        if (failed) {
          const hand = await onFailure({ session: input.sessionID, project, command: cmd, output: text, call, cwd });
          if (hand && output) {
            output.output = `${text}\n\n${hand.text}`;
            toast(hand.notice);
          }
        } else {
          await onSuccess({ session: input.sessionID, command: cmd });
        }
      } catch {
        // never in the way of the command's own result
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
