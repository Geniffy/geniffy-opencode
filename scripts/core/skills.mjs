// Skills: a fix that worked in an earlier session (a test passed after the change), kept with its steps and how to
// check it, and handed to the agent the moment the same error appears, so a problem solved once is not solved again
// from zero. Afterwards the plugin says what happened: the command passing counts as helped, the same error coming
// back counts as not, and a fix that fails three times without ever helping retires. Before a session, each skill is
// checked against the code on disk, so a skill for code that has gone is never handed out.
// The same in every Geniffy plugin; each tool's adapter calls it from its own hooks.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { credentials, readJson, removeFile, scrub, tool, writeJson } from "./lib.mjs";

// ── what was handed out, and what happened next ──────────────────────────────────────────────────────────────
// Kept on this computer for 45 minutes: the skills' ids, the command (secrets removed) and a hash of the error,
// never its lines.
export const HANDED_FOR_MS = 45 * 60_000;
export const norm = (c) => String(c ?? "").replace(/\s+/g, " ").trim().toLowerCase();
const handedName = (session) => path.join("handed", `${String(session || "none").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80)}.json`);

export function errorSig(text) {
  const lines = String(text ?? "").split("\n").map((l) => l.trim())
    .filter((l) => l && !/^exit code \d+$/i.test(l) && !/^failed:?$/i.test(l));
  const pick = (l) => norm(l).replace(/\d+/g, "#").slice(0, 200);
  return lines.length ? createHash("sha256").update(`${pick(lines[0])}|${pick(lines[lines.length - 1])}`).digest("hex") : "";
}
export function handed(session) {
  const r = readJson(handedName(session));
  return r && Date.now() - (r.at || 0) < HANDED_FOR_MS ? r : null;
}
export const setHanded = (session, record) => writeJson(handedName(session), { ...record, at: Date.now() });
export const dropHanded = (session) => removeFile(handedName(session));
export function sameWork(command, record) {
  const c = norm(command);
  if (!c || !record) return false;
  const near = (a, b) => !!b && (a === b || (b.length >= 6 && a.includes(b)) || (a.length >= 6 && b.includes(a)));
  return near(c, record.command) || (record.commands || []).some((k) => near(c, k));
}
export async function sayOutcome(ids, helped) {
  await Promise.all((ids || []).map((id) => tool("skill_outcome", { id, helped }, { timeoutMs: 3000 }).catch(() => null)));
}

// The error as it is sent. Most errors say what they are in their first lines, a Python traceback and many test
// runners in their last, and pytest's collection errors in the middle ("E   ModuleNotFoundError: ..."): a long output
// sends its first and last lines and, from between them, the lines that read as an error. The project's own folder
// is written as "." (it is this computer's, and says nothing about the error), then the command follows. Secrets are
// removed before anything leaves this computer, as they are for every save.
const ERROR_LINE = /^\s*E\s{2,}\S|\b\w*(Error|Exception)\b|\bfatal\b|\bcannot\b|\bnot found\b|\bno such\b|\bFAIL(ED)?\b/i;

function folderForms(dir) {
  const d = String(dir ?? "").replace(/[\\/]+$/, "");
  if (d.length < 4) return [];
  const fwd = d.split("\\").join("/");
  const forms = new Set([d, fwd, fwd.split("/").join("\\")]);
  const drive = fwd.match(/^([A-Za-z]):\/(.*)$/);
  if (drive) forms.add(`/${drive[1].toLowerCase()}/${drive[2]}`);
  return [...forms].sort((a, b) => b.length - a.length);
}

export function errorText(output, command, cwd) {
  let out = String(output ?? "");
  for (const f of folderForms(cwd)) out = out.split(f).join(".");
  const lines = out.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim());
  let said = lines.join("\n").slice(0, 2500);
  if (lines.length > 15) {
    const middle = lines.slice(6, -6).filter((l) => ERROR_LINE.test(l)).slice(0, 6);
    said = [lines.slice(0, 6).join("\n").slice(0, 1000), "...",
            ...(middle.length ? [middle.join("\n").slice(0, 1000), "..."] : []),
            lines.slice(-6).join("\n").slice(-1000)].join("\n");
  }
  const cmd = String(command ?? "").trim();
  return scrub(`${said}${cmd ? `\n$ ${cmd.slice(0, 500)}` : ""}`);
}

// A command failed. Resolves to { text, notice } to hand the agent beside the error, or null: no sign-in, no skill
// that fits, or a Geniffy from before skills. `call` is the tool call's id, so a tool that reports one failure
// through two hooks hands it out once.
export async function onFailure({ session, project, command, output, call, cwd }) {
  if (!credentials() || !String(output ?? "").trim()) return null;
  const cmd = scrub(String(command ?? "").trim());
  const sig = errorSig(scrub(String(output)));
  const before = handed(session);
  if (call && before?.call === call) return null;
  // the same error back for the same work, after skills were handed out for it: they did not help this time
  if (before && before.sig === sig && sameWork(cmd, before)) {
    dropHanded(session);
    await sayOutcome(before.ids, false);
  }
  let found = null;
  try {
    found = await tool("skills", { project, error: errorText(output, command, cwd), limit: 2 }, { timeoutMs: 4000 });
  } catch {
    return null;
  }
  const skills = (Array.isArray(found?.skills) ? found.skills : []).filter((s) => s && typeof s.card === "string" && s.card.trim());
  if (!skills.length) return null;
  setHanded(session, {
    ids: skills.map((s) => s.id).filter(Number.isInteger), command: norm(cmd), sig, ...(call ? { call } : {}),
    commands: [...new Set(skills.flatMap((s) => (s.mentions?.commands || []).map(norm)).filter(Boolean))],
  });
  const what = skills.length === 1 ? "a proven fix" : `${skills.length} proven fixes`;
  return {
    text: `Geniffy: this project has ${what} for an error like this one, learned in an earlier session where it worked. ` +
      "Check that it fits this error before following it, and say so when it does not.\n\n" +
      skills.map((s) => s.card.trim()).join("\n\n"),
    notice: `Geniffy found ${what} for this error.`,
  };
}

// A command passed. When skills were handed out in this session for this command (or one they name), they helped,
// and Geniffy counts it on them. Nearly always nothing was handed out, and this is one file read.
export async function onSuccess({ session, command }) {
  const before = handed(session);
  if (!before || !credentials()) return false;
  if (!sameWork(scrub(String(command ?? "")), before)) return false;
  dropHanded(session);
  await sayOutcome(before.ids, true);
  return true;
}

// Some tools say only what a command printed, not how it ended. Then an output that reads like a failure counts as
// one: a traceback, an error line, a test run with failures, an exit code above zero. A word in the middle of a
// sentence does not.
const FAILED = new RegExp([
  String.raw`(^|\n)\s*(error|fatal|panic|exception|failed|failure|uncaught|traceback \(most recent call last\))\b`,
  String.raw`(^|\n)\s*npm (err!|error)`,
  String.raw`(^|\n)\s*\w*(Error|Exception)(\s*\[\w+\])?:`,
  String.raw`(^|\n)\s*E\s{2,}\S`,
  String.raw`\b(command not found|no such file or directory|is not recognized as an internal or external command)\b`,
  String.raw`\b([1-9]\d* (failed|errors?)|tests? failed|exit(ed with)? (code|status) [1-9]\d*)\b`,
].join("|"), "i");
export const readsFailed = (text) => FAILED.test(String(text ?? ""));

// ── checked against the code on disk ─────────────────────────────────────────────────────────────────────────
const git = (args, cwd, timeout = 3000) =>
  execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "ignore"], timeout, maxBuffer: 64 * 1024 * 1024 }).toString();

export function repoRoot(cwd) {
  try {
    return git(["rev-parse", "--show-toplevel"], cwd || process.cwd(), 2000).trim() || null;
  } catch {
    return null;
  }
}

// a file as a session wrote it, relative to where it ran: "src/dates.ts", "./app.yml", "src/dates.ts:42". Not one in
// a home folder or a variable ("~/.bashrc", "$HOME/x"): those are this computer's, not the project's
function relativeFile(f) {
  const s = String(f || "").trim().replace(/\\/g, "/").replace(/:\d+(?::\d+)?$/, "").replace(/^\.\//, "");
  if (!s || /^[~$%]/.test(s) || path.isAbsolute(s) || /^[a-zA-Z]:\//.test(s) || s.split("/").includes("..")) return null;
  return /\.[A-Za-z0-9]+$/.test(s) || s.includes("/") ? s : null;
}

// a name worth looking for in the code: one that reads like code (clock.today(), parse_date, getUserById), looked
// for without its brackets. Not an error code or a setting in capitals (ECONNREFUSED, NOTES_DB): those live in logs
// and environments, never in the code, so their absence says nothing
function symbolOf(s) {
  const raw = String(s || "").trim();
  const m = raw.replace(/\(.*\)$/, "");
  if (!/^[A-Za-z_$][\w$.:-]{3,80}$/.test(m) || m === m.toUpperCase()) return null;
  return /[.(_]|[a-z][A-Z]/.test(raw) ? m : null;
}

// a file git is told to ignore (a build's output, a dependency) may come and go without the code changing
function ignored(f, root) {
  try {
    git(["check-ignore", "-q", "--", f], root, 2000);
    return true;
  } catch {
    return false;
  }
}

export function missingOnDisk(mentions, root, cwd = root) {
  const out = [];
  let tracked = null;
  const isTracked = (f) => {
    if (tracked === null) {
      try {
        tracked = git(["ls-files"], root, 5000).split("\n").filter(Boolean);
      } catch {
        tracked = [];
      }
    }
    return tracked.some((p) => p === f || p.endsWith(`/${f}`));
  };
  for (const raw of mentions?.files || []) {
    const f = relativeFile(raw);
    if (!f) continue;
    const here = [root, cwd].some((base) => base && fs.existsSync(path.join(base, f)));
    if (!here && !isTracked(f) && !ignored(f, root)) out.push(raw);
  }
  for (const raw of mentions?.symbols || []) {
    const sym = symbolOf(raw);
    if (!sym) continue;
    try {
      git(["grep", "-q", "-F", "--", sym], root);
    } catch (e) {
      if (e?.status === 1) out.push(raw);   // 1 is "not found"; anything else (a timeout, no git) says nothing
    }
  }
  return out;
}

// Checks this project's skills within a time budget, the ones with something missing or parked first: a file or name
// it uses that is gone sets it aside (parked, never handed out), found again brings it back, and still gone a day
// later retires it. A skill that is live with everything there needs no call. A folder that is not a git repository
// is not checked.
export async function checkSkills(project, cwd, { most = 30, calls = 5, budgetMs = 4500 } = {}) {
  const until = Date.now() + budgetMs;
  const root = repoRoot(cwd);
  if (!root || !credentials()) return { checked: 0, parked: 0 };
  let listed;
  try {
    listed = await tool("skills", { project, limit: most }, { timeoutMs: 3000 });
  } catch {
    return { checked: 0, parked: 0 };
  }
  const due = [];
  for (const s of (Array.isArray(listed?.skills) ? listed.skills : []).slice(0, most)) {
    if (typeof s?.id !== "number" || Date.now() > until) continue;
    const missing = missingOnDisk(s.mentions, root, cwd);
    if (missing.length || s.review === "parked") due.push({ id: s.id, ok: !missing.length, missing });
  }
  let checked = 0, parked = 0;
  for (const d of due.slice(0, calls)) {
    if (Date.now() > until) break;
    try {
      const out = await tool("check_skill", d, { timeoutMs: Math.max(500, Math.min(2500, until - Date.now())) });
      checked += 1;
      if (out?.review === "parked" || out?.status === "ended") parked += 1;
    } catch {
      // a Geniffy from before skills, or a sign-in that only reads: nothing is set aside
    }
  }
  return { checked, parked };
}
