// How OpenCode 2 says things, as they are written down (core/transcript.mjs): what the person typed, each tool that ran
// with what came back and the lines it changed, and how what was left running in the background ended.
import { changesInPatch, isEdit, saidText, toolCall, toolResult } from "./core/record.mjs";
import { withoutAdded } from "./session.mjs";
import { BEHIND, STOPPED, at, chosen, inProject, whole } from "./words.mjs";

const picture = (file) => /^image\//.test(file?.mime || "");

// what a tool gave back: text, with a word for a picture or a file among it
export const textOf = (content) => (Array.isArray(content) ? content : [])
  .map((c) => (c?.type === "text" ? String(c.text ?? "") : picture(c) ? "[image]" : c?.type === "file" ? "[file]" : ""))
  .filter(Boolean).join("\n\n");

// What the person typed. A skill they picked is named where their words do not name it.
export function typedIn({ text, files, skills }) {
  const named = (skills || []).filter((s) => s?.name && !s.mention).map((s) => `/${s.name}`);
  return saidText([...named, String(text ?? "").trim(), ...(files || []).filter(picture).map(() => "[image]")].filter(Boolean).join("\n"));
}

// ── how a call came out: { text, failed, task } ─────────────────────────────────────────────────────────
// task: what it goes on as in the background, under the name its end will come back with (cameBack).
const stopped = (text) => ({ text: [STOPPED, text].filter(Boolean).join("\n") });

// A command's output has its end below it: "Exit code: 2", and that it ran out of time.
function commandEnd(output, about) {
  const end = /(?:^|\n\n)(?:Command timed out(?: after ([\d.]+) seconds)?[^\n]*\n)?Exit code: ([^\n]*)\s*$/.exec(output);
  const text = whole(end ? output.slice(0, end.index) : output).replace(/^\(no output(?:, exit code 0)?\)/, "").trim();
  if (about.state === "cancelled") return stopped(text.replace(/\s*\bCancelled$/, ""));
  if (about.timeout) return { text: `Stopped: it ran longer than ${end?.[1] ? `${Math.round(end[1])} seconds` : "it may"}.\n${text}`, failed: true };
  const bad = about.signal || (Number.isInteger(about.exit) && about.exit !== 0);
  return bad ? { text: `Exit code ${end?.[2] || (about.exit ?? about.signal)}\n${text}`, failed: true } : { text };
}

function failure({ name, dir }, { error, content, metadata: about = {} }) {
  const said = String(error.message ?? "");
  if (about.interrupted) {                           // a command the person stopped: what it had printed, then a note on it
    const extra = String(about.notice ?? "");
    return stopped(whole(extra && said.endsWith(extra) ? said.slice(0, -extra.length) : said));
  }
  if (error.type === "permission.rejected") return { text: `It was declined: ${said}` };
  if (error.type !== "aborted") return { text: inProject(name, whole(said), dir), failed: true };
  if (/^The user declined/.test(said)) return { text: "The user declined it." };
  if (/^The user dismissed/.test(said)) return { text: "The user did not answer." };
  return stopped(inProject(name, whole(textOf(content)), dir));
}

function outcome(call, done, { dir, own }) {
  const { name } = call, about = done.metadata || {};
  if (done.error) return failure({ name, dir }, done);
  const task = { shell: about.shellID, subagent: about.sessionID, execute: about.jobID }[name];
  if (task && (about.status === "running" || name === "execute")) return { text: BEHIND, task };
  const text = withoutAdded(textOf(done.content));
  if (name === "shell") return commandEnd(text, about);
  // a script can ask Geniffy's tools as well, and what those bring back is the memory itself
  if (name === "execute" && (about.toolCalls || []).some((c) => own(String(c?.tool || "")))) {
    return { text: "(not sent: what Geniffy's memory said is in it)", failed: about.error === true };
  }
  return { text: inProject(name, whole(text), dir), failed: name === "execute" && about.error === true };
}

// the lines a call changed, as they stand in the files: { path, added, removed, hunks } for each
const changed = (about) => (Array.isArray(about?.files) ? about.files : []).filter((f) => typeof f?.file === "string")
  .map((f) => ({ ...(changesInPatch(f.patch)[0] || { added: f.additions || 0, removed: f.deletions || 0, hunks: [] }), path: f.file }));

// A tool's call with what came back: { messages, task }.
//   call   { id, name, input, at }, as it was called
//   done   { content, metadata, error, at }, as it ended
export function ranTool({ at: began, ...call }, done, { dir, own = () => false }) {
  const { text, failed, task } = outcome(call, done, { dir, own }), changes = changed(done.metadata), edit = isEdit(call.name);
  const messages = [{ ...toolCall({ ...call, dir, changes: edit ? changes : null }), ...at(began) },
                    { ...toolResult({ ...call, output: text, failed }), ...at(done.at) }];
  if (changes.length && !edit) {                     // what a script changed, as the edit it made
    const made = { id: `${call.id}-files`, name: "patch", input: changes.map((c) => `*** Update File: ${c.path}`).join("\n") };
    messages.push({ ...toolCall({ ...made, dir, changes }), ...at(done.at) }, { ...toolResult({ ...made, output: "Changed by the script." }), ...at(done.at) });
  }
  const chose = call.name === "question" ? saidText(chosen(call.input?.questions, done.metadata?.answers)) : "";
  if (chose) messages.push({ role: "user", content: chose, ...at(done.at) });
  return { messages, task };
}

// How something in the background ended, as OpenCode tells the agent then: { task, text, failed }.
export function cameBack({ text, metadata: about = {} }) {
  const said = String(text ?? "").replace(/^[\s\S]*?<background-result [\s\S]*?">\n/, "").replace(/\n<\/background-result>\s*$/, "")
    .replace(/\n\nBackground work still running:\n[\s\S]*$/, "");
  if (about.source === "shell") return { task: about.shellID, ...commandEnd(said, about) };
  const task = { subagent: about.childID, codemode: about.jobID }[about.source];
  return { task, ...(about.state === "cancelled" ? stopped(whole(said)) : { text: whole(said), failed: about.state === "error" }) };
}
