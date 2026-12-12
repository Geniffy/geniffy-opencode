// OpenCode 1's messages as they are written down (core/transcript.mjs): what the person and the agent said, every tool
// that ran with what came back, the lines each edit changed, and the tokens each answer used.
import { changesInPatch, isEdit, saidText, toolCall, toolResult } from "./core/record.mjs";
import { HANDLED, withoutAdded } from "./session.mjs";
import { BEHIND, STOPPED, at, chosen, declined, fileRead, inProject, whole } from "./words.mjs";

const texts = (m) => (m.parts || []).filter((p) => p?.type === "text" && typeof p.text === "string");

// What the person typed. OpenCode puts words of its own beside it (synthetic: a file it read for the prompt, what
// Geniffy recalled), and "ignored" ones the model never gets.
export const typedIn = (parts) => texts({ parts }).filter((p) => !p.synthetic && !p.ignored).map((p) => p.text).join("\n").trim();

// The messages to write down, oldest first. mark: where the last look stopped. born: when the session began; what is
// older was copied from the session it was forked from, and saved there. An answer still being written waits, with what
// was typed meanwhile.
export function unread(list, mark, born = 0) {
  const when = (m) => m.info.time?.created || 0;
  const own = list.filter((m) => m?.info && when(m) >= born);
  const i = mark.id ? own.findIndex((m) => m.info.id === mark.id) : -1;
  const rest = i < 0 ? own.filter((m) => (mark.read ? when(m) > mark.at : when(m) >= mark.at)) : own.slice(mark.read ? i + 1 : i);
  const last = rest.findLastIndex((m) => m.info.role === "assistant"), answer = rest[last]?.info;
  return answer && !answer.time?.completed && !answer.error ? rest.slice(0, last) : rest;
}

// ── the tools ───────────────────────────────────────────────────────────────────────────────────────────
// a sub-agent's answer: <task id="ses_…" state="completed"><task_result>…</task_result></task>. From an OpenCode of before
// early 2026, its words with a line on how to carry on with it.
function taskIn(text) {
  const t = /^\s*<task id="([^"]+)" state="(\w+)">([\s\S]*)<\/task>\s*$/.exec(text);
  const said = /<(task_result|task_error)>\n?([\s\S]*?)\n?<\/\1>\s*$/.exec(t ? t[3] : text);
  if (t) return { id: t[1], state: t[2], text: (said ? said[2] : t[3]).trim() };
  const words = said ? said[2] : text.replace(/<task_metadata>[\s\S]*?<\/task_metadata>\s*$/, "").replace(/^task_id:[^\n]*\n+/, "");
  return { id: "", state: "completed", text: words.trim() };
}

// how a call came out: { text, failed }
function outcome({ tool, state, dir }) {
  if (state.status === "error") {
    if (state.metadata?.interrupted || /^(?:Tool execution aborted|Cancelled)$/.test(state.error)) {
      return { text: [STOPPED, whole(state.metadata?.output)].filter(Boolean).join("\n") };
    }
    const no = declined(state.error);
    return no ? { text: no } : { text: inProject(tool, whole(state.error), dir), failed: true };
  }
  if (state.status !== "completed") return { text: STOPPED };        // OpenCode was closed while it ran
  let text = withoutAdded(state.output);
  if (tool === "task") {
    const task = taskIn(text);
    return task.state === "running" ? { text: BEHIND } : { text: whole(task.text), failed: task.state === "error" };
  }
  if (tool === "read") text = fileRead(text);
  const about = /\n*<shell_metadata>\n([\s\S]*?)\n<\/shell_metadata>\s*$/.exec(text);
  text = inProject(tool, whole(about ? text.slice(0, about.index) : text), dir);
  if (about && /aborted the command/.test(about[1])) return { text: [STOPPED, text].filter(Boolean).join("\n") };
  const late = about && /exceeding timeout (\d+) ms/.exec(about[1]);
  if (late) return { text: `Stopped: it ran longer than ${Math.round(late[1] / 1000)} seconds.\n${text}`, failed: true };
  const code = state.metadata?.exit;
  return Number.isInteger(code) && code !== 0 ? { text: `Exit code ${code}\n${text}`, failed: true } : { text };
}

function* ranTool(p, { dir, own }) {
  const name = String(p.tool || "tool"), state = p.state || {};
  if (own(name)) return;                                             // what Geniffy's tools bring back is the memory itself
  const { text, failed } = outcome({ tool: name, state, dir });
  // an edit says which lines it changed, as they stand in the file (a replacement everywhere in it changes many)
  const changes = isEdit(name) && typeof state.metadata?.diff === "string" ? changesInPatch(state.metadata.diff) : null;
  const one = { id: p.callID, name, input: state.input };
  yield { ...toolCall({ ...one, dir, changes }), ...at(state.time?.start) };
  yield { ...toolResult({ ...one, output: text, failed }), ...at(state.time?.end ?? state.time?.start) };
  const chose = name === "question" ? saidText(chosen(state.input?.questions, state.metadata?.answers)) : "";
  if (chose) yield { role: "user", content: chose, ...at(state.time?.end) };
}

// ── the messages ────────────────────────────────────────────────────────────────────────────────────────
// Each message as one line for the log: { at, messages, model, use }.
//   dir     the project's folder
//   own     whether a tool is Geniffy's
//   typed   what the person typed for a message made of a command of theirs ("/review 12"), by the message's id
//   tasks   the calls that sent a sub-agent to the background, by its session: kept from one look to the next
export function linesOf(list, { dir, own = () => false, typed = new Map(), tasks = new Map() }) {
  // Prompts that are not part of the conversation, and what is said to them is not either: a command the person ran
  // themselves, and a Geniffy command, whose answer is a sentence. One typed while the agent works leaves nothing out.
  const aside = new Map();
  let working = false;       // whether the agent goes on after its last message: it ended with a tool's call
  return list.map(({ info, parts = [] }) => {
    const messages = [];
    if (info.role === "user") {
      const words = texts({ parts });
      if (words.some((p) => p.synthetic && /^The following tool was executed by the user/.test(p.text))) aside.set(info.id, "theirs");
      else if (words.some((p) => p.text.startsWith(HANDLED))) aside.set(info.id, working ? "" : "ours");
      if (aside.has(info.id)) return { at: info.time?.created, messages };
      for (const p of words.filter((w) => w.synthetic)) {
        const task = taskIn(p.text), call = tasks.get(task.id);      // how one in the background ended
        if (call) messages.push({ ...toolResult({ ...call, output: task.text, failed: task.state === "error" }), ...at(info.time?.created) });
      }
      const command = parts.find((p) => p?.type === "subtask" && p.command)?.command;
      const pictures = parts.filter((p) => p?.type === "file" && /^image\//.test(p.mime || "")).map(() => "[image]");
      const said = saidText([typed.get(info.id) || typedIn(parts) || (command ? `/${command}` : ""), ...pictures].filter(Boolean).join("\n"));
      if (said) messages.push({ role: "user", content: said, ...at(info.time?.created) });
      return { at: info.time?.created, messages };
    }
    const t = info.tokens || {}, used = { input: t.input, cache_read: t.cache?.read, cache_write: t.cache?.write,
                                          output: (t.output || 0) + (t.reasoning || 0) };
    const use = Object.values(used).some((n) => n > 0) ? { id: info.id, model: info.modelID, used } : undefined;
    const ran = parts.some((p) => p?.type === "tool"), kind = aside.get(info.parentID);
    if (kind === "ours") aside.set(info.parentID, "");
    working = ran && kind !== "theirs";
    // the summary OpenCode makes of a long conversation is nobody's words
    for (const p of info.summary === true || kind === "theirs" || (kind === "ours" && !ran) ? [] : parts) {
      if (p?.type === "text" && !p.synthetic && !p.ignored) {
        const said = saidText(p.text);
        if (said) messages.push({ role: "assistant", content: said, ...at(p.time?.end ?? p.time?.start ?? info.time?.created) });
      } else if (p?.type === "tool") {
        const behind = p.tool === "task" ? taskIn(String(p.state?.output ?? "")) : null;
        if (behind?.state === "running") tasks.set(behind.id, { id: p.callID, name: p.tool, input: p.state.input });
        messages.push(...ranTool(p, { dir, own }));
      }
    }
    return { at: info.time?.completed ?? info.time?.created, messages, model: info.modelID, use };
  });
}

// "Stop" when the agent finished what it was asked, "StopFailure" when an error or the person stopped it
export const endOf = (list) => (list.findLast((m) => m.info.role === "assistant")?.info.error ? "StopFailure" : "Stop");
