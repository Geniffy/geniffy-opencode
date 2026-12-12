// What OpenCode's tools say, without what it adds for the model alone: where it put the rest of a long output, how to
// carry on with a sub-agent, the tags around a file. The same for both versions of OpenCode.
import path from "node:path";

export const STOPPED = "Stopped before it ended.", BEHIND = "Started in the background.";
export const at = (ms) => (Number.isFinite(ms) ? { time: new Date(ms).toISOString() } : {});   // when something happened

// where a long output was cut and the rest of it lies: a file on this computer
const REST = [
  /(?:The tool call succeeded but the output was truncated\. )?Full output saved to: [^\n]*(?:\nUse (?:the Task tool|Grep) [^\n]*)?/g,
  /\[full output saved to [^\]\n]*\]/gi,
  /^\.\.\.output truncated\.\.\.$/gm,
];
export const whole = (text) => REST.reduce((s, cut) => s.replace(cut, ""), String(text ?? "")).replace(/\n{3,}/g, "\n\n").trim();

// Files as the project names them, in what OpenCode's own file tools say: they write whole paths, with this computer's
// folders in them.
const FILE_TOOLS = new Set(["read", "grep", "glob", "list", "edit", "write", "apply_patch", "patch", "multiedit", "lsp"]);
export function inProject(tool, text, dir) {
  if (!FILE_TOOLS.has(tool) || !dir) return text;
  const own = dir.replace(/[\\/]+$/, "");
  return [own, own.replace(/\\/g, "/")].reduce((s, d) => s.split(`${d}${path.sep}`).join("").split(`${d}/`).join(""), text);
}

// a file that was read: <path>, <type> and <content> around its lines, and the project's instructions that came with it
export const fileRead = (text) => String(text ?? "").replace(/\n*<system-reminder>[\s\S]*<\/system-reminder>\s*$/, "")
  .replace(/^<path>[^\n]*<\/path>\n<type>[^\n]*<\/type>\n<(content|entries)>\n?/, "").replace(/\n*<\/(?:content|entries)>\s*$/, "");

// What a person declined or put off, in words that say so: OpenCode gives it as an error of the tool. null for a real one
export function declined(error) {
  const text = String(error ?? "").trim();
  const why = /^The user rejected permission to use this specific tool call(?: with the following feedback: ([\s\S]*))?/.exec(text);
  if (why) return `The user declined it.${why[1] ? ` ${why[1].replace(/\.$/, "")}` : ""}`;
  return /^The user dismissed this question/.test(text) ? "The user did not answer." : null;
}

// what the person chose when they were asked something, as their own words: each question with its answer
export const chosen = (questions, answers) => (Array.isArray(questions) && Array.isArray(answers) ? questions : [])
  .map((q, i) => {
    const said = [answers[i]].flat().filter((a) => typeof a === "string" && a.trim()).join(", ");
    return said ? `${String(q?.question || q?.header || "").trim()} ${said}`.trim() : "";
  }).filter(Boolean).join("\n");
