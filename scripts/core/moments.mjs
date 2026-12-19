// Two more moments Geniffy speaks at, beside the start of a session, a failed command and the command about to run again.
// The same file in the Claude Code, Codex and OpenCode add-ons:
//
//   a prompt     what the project's memory holds that clearly bears on what the person just asked comes with it: the
//                memories, rules, skills and lessons, and what was tried and did not work. Each once a session, and
//                nothing at all when nothing clearly bears on it, which is most prompts (Geniffy's turn briefing).
//   an edit      before the agent changes a file that an attempt that did not work changed, or that one of the
//                project's rules names, it is told, once a session (in OpenCode, whose add-ons cannot speak before an
//                edit, as it reads the file it is about to change). Nothing is ever stopped.
//
// What makes an edit cheap is what the start of a session keeps on this computer (keepKnown): how many skills, attempts
// and rules the project has, and the files the attempts and rules name, by id. Never what any of them says: that is
// asked for only when one applies. A prompt is one quick read, cut off after two and a half seconds.
import fs from "node:fs";
import path from "node:path";
import { afterRecall, recalled as recalledLine } from "./labels.mjs";
import { asking, credentials, readJson, scrub, tool, writeJson } from "./lib.mjs";
import { repoRoot } from "./skills.mjs";

export const KNOWN_FOR_MS = 14 * 24 * 3600_000;
const safe = (s) => String(s || "none").replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 80);
const knownName = (project) => path.join("known", `${safe(project)}.json`);
const recalledName = (session) => path.join("recalled", `${safe(session)}.json`);
// a word that is a domain, not a file ("api.geniffy.com"), and the shorthands a sentence uses ("e.g.")
const NOT_FILES = /\.(com|org|net|io|dev|ai|app|co|in|uk|us|eu|sh)$|^(e\.g|i\.e|etc|vs)$/i;

// the files a rule or a lesson names in its own words: "Never hand-edit src/v4.css" names src/v4.css
export function filesNamed(text) {
  const out = [];
  for (const m of String(text || "").matchAll(/[\w./-]*[A-Za-z_][\w-]*\.[A-Za-z][A-Za-z0-9]{0,7}\b/g)) {
    const f = m[0].replace(/^\.\//, "").replace(/\.+$/, "");
    if (f.length < 4 || NOT_FILES.test(f) || /^\d/.test(path.posix.basename(f))) continue;
    if (!out.includes(f)) out.push(f);
  }
  return out;
}

const RULE_WORDS = ["title", "statement", "applies_when", "do", "dont", "why", "example"];

// a rule in one line: what to do, then when it applies, what to do and not to do, and why. One that Geniffy has not
// worded that way yet says its statement
function ruleLine(r) {
  const part = (label, text) => (String(text || "").trim() ? ` ${label}: ${String(text).trim()}` : "");
  const said = String(r.title || "").trim();
  if (!said) return `- Rule: ${String(r.statement).trim()}${r.applies_when ? ` (when: ${r.applies_when})` : ""}`;
  return `- Rule: ${said}${/[.!?]$/.test(said) ? "" : "."}${part("When", r.applies_when)}${part("Do", r.do)}` +
    `${part("Don't", r.dont)}${part("Why", r.why)}`;
}

const key = (f) => String(f || "").trim().replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();

export function keepKnown(project, listed, gone = []) {
  const skills = (Array.isArray(listed?.skills) ? listed.skills : []).filter((s) => (s?.review || "live") === "live");
  const attempts = (Array.isArray(listed?.attempts) ? listed.attempts : [])
    .filter((a) => Number.isInteger(a?.id) && (a.review || "live") === "live" && !gone.includes(a.id));
  const rules = (Array.isArray(listed?.rules) ? listed.rules : []).filter((r) => Number.isInteger(r?.id));
  const files = {};
  const add = (f, id, kind) => {
    const k = key(f);
    if (!k || k.startsWith("/") || /^[a-z]:\//.test(k) || k.split("/").includes("..")) return;
    files[k] = [...(files[k] || []).filter((x) => x.id !== id), { id, kind }];
  };
  for (const a of attempts) for (const f of a.mentions?.files || []) add(f, a.id, "attempt");
  for (const r of rules) for (const f of filesNamed(RULE_WORDS.map((k) => r[k] || "").join(" "))) add(f, r.id, "rule");
  const out = { at: Date.now(), skills: skills.length, attempts: attempts.length, rules: rules.length, files };
  writeJson(knownName(project), out);
  return out;
}

export function known(project) {
  const r = readJson(knownName(project));
  return r && Date.now() - (r.at || 0) < KNOWN_FOR_MS ? r : null;
}

// What a session was told, kept on this computer for a couple of days: the ids of what it was handed, so nothing is
// handed twice, and for the lines the person sees, whether Geniffy could not be reached and how many memories the
// session's saves had taught when last said (labels.mjs).
export const notesOf = (session) => readJson(recalledName(session)) || {};
export const keepNotes = (session, patch) => writeJson(recalledName(session), { ...notesOf(session), ...patch, at: Date.now() });
const recalled = (session) => notesOf(session).ids || [];
const markRecalled = (session, ids) => keepNotes(session, { ids: [...new Set([...recalled(session), ...ids])] });

// ── a prompt ─────────────────────────────────────────────────────────────────────────────────────────────────
// Resolves to { text, notice }, either of them null, or null: text for the agent to get with the prompt, and notice, the
// lines the person sees (labels.mjs): what was recalled, what the session's saves taught since they were last said, and
// once a session that Geniffy could not be reached. Null for a short or slash prompt, a Geniffy from before turns (it
// would send a whole briefing, so it is not used), or nothing to say: nothing clearly bears on the prompt, all of it was
// told already this session, and no save taught anything new.
export const TURN_CHARS = 2500;
const HEAD = "Geniffy: from this project's memory, this may bear on what was just asked. Check that it fits before " +
  "you use it, and say so when it does not.";
const list = (x) => (Array.isArray(x) ? x : []);

function toSay(session, found, kept) {
  const { lines, notes } = afterRecall(notesOf(session), found, kept);
  keepNotes(session, notes);
  return lines.length ? lines.join("\n") : null;
}

export async function recallForPrompt({ session, project, prompt }) {
  const words = String(prompt || "").trim();
  if (!credentials() || words.startsWith("/") || words.split(/\s+/).length < 4) return null;
  const told = recalled(session);
  let found;
  try {
    found = await tool("briefing", {
      project, cue: scrub(words).slice(0, 4000), turn: true, budget_chars: TURN_CHARS,
      skip_lessons: told.filter(Number.isInteger), skip_memories: told.filter((x) => /^memory:\d+$/.test(x)),
      ...asking(session),
    }, { timeoutMs: 2500 });
  } catch (err) {
    // signed out, said where the sign-in is looked at; or refused, a Geniffy with no such tool: nothing to say here
    if (err?.name === "NotSignedIn" || err?.code === -32601 || err?.code === -32602) return null;
    const notice = toSay(session, null);
    return notice ? { text: null, notice } : null;
  }
  if (found?.turn !== true) return null;
  const said = typeof found.briefing === "string" ? found.briefing.trim() : "";
  const lessons = [...list(found.lessons), ...list(found.attempts)].map((x) => x?.id).filter(Number.isInteger);
  const memories = list(found.memories).map((m) => m?.id).filter((id) => /^memory:\d+$/.test(String(id)));
  if (said) markRecalled(session, [...lessons, ...memories]);
  const notice = toSay(session, said ? Math.max(lessons.length + memories.length, 1) : 0, found.saved?.memories);
  return said || notice ? { text: said ? `${HEAD}\n\n${said}` : null, notice } : null;
}

// ── an edit ──────────────────────────────────────────────────────────────────────────────────────────────────
// A folder can have two spellings: the one the agent was started in, and the real one, which git answers with. They
// differ where a link or a short Windows name is on the way to it. A file that is not there yet is in a folder that is.
export function real(p) {
  const left = [];
  for (let at = path.resolve(p); ; at = path.dirname(at)) {
    try {
      return path.join(fs.realpathSync.native(at), ...left);
    } catch {
      if (path.dirname(at) === at) return path.resolve(p);
      left.unshift(path.basename(at));
    }
  }
}

function inside(root, file) {
  const rel = path.relative(root, file);
  return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? key(rel) : null;
}

// The file as the project's memory names it: relative to the repository, or to the folder the agent is in.
export async function fileKeys(file, cwd) {
  const here = cwd || process.cwd();
  const abs = path.resolve(here, String(file || "")), name = path.basename(abs);
  const root = (await repoRoot(cwd)) || here;
  return { rel: inside(root, abs) || inside(real(root), path.join(real(path.dirname(abs)), name)), base: key(name) };
}

// what the project learned that names this file. Git is asked only when some name in it ends like this file's
export async function namesFile(project, file, cwd) {
  const files = known(project)?.files || {}, last = key(path.basename(String(file || "").replace(/\\/g, "/")));
  if (!Object.keys(files).some((f) => path.posix.basename(f) === last)) return [];
  const { rel, base } = await fileKeys(file, cwd);
  const hits = [];
  for (const [f, ids] of Object.entries(files)) {
    const same = (rel && (f === rel || rel.endsWith(`/${f}`))) || (!f.includes("/") && f === base);
    if (same) hits.push(...ids);
  }
  return hits;
}

// Resolves to { text, notice } before the edit, or null (nearly always, after one file read). A file that many things
// name gets them a few at a time, the next ones with its next edit.
const MOST_SAID = 6;

export async function beforeEdit({ session, project, file, cwd }) {
  if (!credentials() || !file) return null;
  const told = recalled(session);
  const hits = (await namesFile(project, file, cwd)).filter((h) => !told.includes(h.id));
  if (!hits.length) return null;
  let listed;
  try {
    listed = await tool("skills", { project, limit: 50, ...asking(session) }, { timeoutMs: 3000 });
  } catch {
    return null;
  }
  const ids = new Set(hits.map((h) => h.id).slice(0, MOST_SAID));
  const lines = [
    ...(Array.isArray(listed?.attempts) ? listed.attempts : [])
      .filter((a) => ids.has(a?.id) && typeof a.line === "string" && a.line.trim()).map((a) => a.line.trim()),
    ...(Array.isArray(listed?.rules) ? listed.rules : [])
      .filter((r) => ids.has(r?.id) && String(r.title || r.statement || "").trim()).map(ruleLine),
  ];
  markRecalled(session, [...ids]);
  if (!lines.length) return null;
  const name = path.basename(String(file));
  return {
    text: `Geniffy: before you change ${name}, this project learned in earlier sessions:\n${lines.join("\n")}\n` +
      "Keep it in mind for this change. Nothing is stopped.",
    notice: recalledLine(lines.length, name),
  };
}
