// Skills: a fix that worked in an earlier session (a test passed after the change), kept with its steps and how to
// check it, and handed to the agent the moment the same error appears, so a problem solved once is not solved again
// from zero. Afterwards the plugin says what happened: the command passing counts as helped, the same error coming
// back counts as not, and a fix that fails three times without ever helping retires. Before a session, each skill is
// checked against the code on disk, so a skill for code that has gone is never handed out.
// Attempts (Geniffy 3.10): a fix an earlier session tried that did not work, with why and what worked instead. Handed
// out beside an error with the skills, checked against the code like them, and warned about before the same command
// runs again (the warning never stops the command).
// The same in every Geniffy plugin; each tool's adapter calls it from its own hooks.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { asking, credentials, readJson, removeFile, scrub, tool, writeJson } from "./lib.mjs";
import { askGit, printed } from "./record.mjs";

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

// ── commands, as they are compared ───────────────────────────────────────────────────────────────────────────
// The same rules as Geniffy's (attempts.command_key): a command line holds more than its command, a cd before it, a
// pipe through tail after it, settings and redirections. "python manage.py migrate 2>&1 | tail -30" runs
// "python manage.py migrate", and so do "cd app && python3 manage.py migrate --noinput" and, in PowerShell,
// "& .\.venv\Scripts\python.exe manage.py migrate | Select-Object -Last 30".
const SEPARATORS = /(&&|\|\||;|\|)/;
const PREFIX = /^(?:(?:cd|pushd|popd|export|set|unset|source|clear|time|sudo|nohup|set-location|push-location|pop-location)\b|\.\s|\$env:\w+\s*=)/i;
const FILTER = /^(?:(?:tail|head|grep|egrep|fgrep|rg|sort|uniq|wc|less|more|tee|cut|awk|sed|tr|cat|jq|true|false|(?:select|where|sort|tee|measure|foreach)-object|select-string|out-(?:null|string|host|file)|format-(?:table|list))\b|[%?]\s)/i;
const ENV = /^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+)+/;
const REDIRECT = /\s*(?:\d?>>?|&>)\s*(?:&\d|\S+)|\s+<\s*\S+/g;
// how a fix is checked (a test run) or a look around: never the fix itself, so never warned about
const TEST = new RegExp([
  String.raw`^(python -m )?(pytest|py\.test|tox|nox|unittest)\b`, String.raw`^(npm|pnpm|yarn|bun) (run )?test\b`,
  String.raw`^(npx |pnpm exec |yarn )?(jest|vitest|mocha|ava|playwright test|cypress run)\b`, String.raw`^node --test\b`,
  String.raw`^(go|cargo|deno|dotnet|mix|swift) test\b`, String.raw`^(mvn|gradle|\./gradlew|make|rake|ctest|phpunit|rspec)\b.*\btest`,
].join("|"));
const LOOK = /^(ls|dir|cat|head|tail|less|more|grep|rg|find|pwd|echo|which|where|type|env|printenv|stat|file|wc|tree|get-(?:childitem|content|location|command|item|process|date)|test-path|resolve-path|select-string|write-(?:output|host))\b|^git (status|diff|log|show|branch|remote|rev-parse|ls-files|blame)\b/;

// Every command a line runs, in order: each one on its own line or after &&, || or ; (0.5.1: an agent's script of
// several lines ran `python manage.py migrate` on its third line, and the warning never saw it, 5 Dec 2026).
export function commandKeys(command) {
  const out = [];
  for (const line of String(command ?? "").split(/\r?\n/)) {
    let afterPipe = false;
    for (const tok of line.split(SEPARATORS)) {
      if (tok === "&&" || tok === "||" || tok === ";") { afterPipe = false; continue; }
      if (tok === "|") { afterPipe = true; continue; }
      let p = tok.trim().replace(ENV, "").replace(REDIRECT, "").trim().replace(/^[()]+|[()]+$/g, "").trim();
      if (!p || PREFIX.test(p) || (afterPipe && FILTER.test(p))) continue;
      p = p.toLowerCase().replace(/^(?:\$\w+\s*=\s*)?&\s+/, "").replace(/^["']?(?:[^\s"']*[\\/])?python(?:3(?:\.\d+)?)?(?:\.exe)?["']?(?=\s|$)/, "python")
        .replace(/^py(\s+-3(\.\d+)?)?\s/, "python ").replace(/^(?:\.[\\/])?node_modules[\\/]\.bin[\\/]/, "")
        .replace(/^\.[\\/]manage\.py\b/, "python manage.py").replace(/["']/g, "").replace(/\s+/g, " ").trim();
      if (p && !out.includes(p)) out.push(p);
    }
  }
  return out;
}

export const commandKey = (command) => commandKeys(command)[0] || "";
const checks = (k) => TEST.test(k) || LOOK.test(k);

// everything the line runs is a test run or a look around
export function isCheck(command) {
  const keys = commandKeys(command);
  return keys.length > 0 && keys.every(checks);
}

function sameKey(a, b) {
  const ta = a.split(" ").filter(Boolean), tb = b.split(" ").filter(Boolean);
  if (!ta.length || !tb.length) return false;
  if (ta.join(" ") === tb.join(" ")) return true;
  const [short, long] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  return short.length >= 2 && short.every((w, i) => long[i] === w);
}

// the two lines run the same command, one that is not a check: the same words, or one the other with more options
// after it; never another subcommand. Any of the commands each line runs may be the one
export function sameCommand(a, b) {
  const pick = (c) => { const keys = commandKeys(c); const fix = keys.filter((k) => !checks(k)); return fix.length ? fix : keys; };
  const ka = pick(a), kb = pick(b);
  return ka.some((x) => kb.some((y) => sameKey(x, y)));
}

// ── attempts that did not work, and the warning before one runs again ────────────────────────────────────────
// At session start the project's attempts are checked against the code and the live ones kept here, as their ids and
// the commands they ran (secrets removed), never what they say: a command about to run is compared with them on this
// computer, with no call to Geniffy, and only a match asks Geniffy for the attempt's words. Each one is warned about
// once a session, and nothing is ever stopped.
const safe = (s) => String(s || "none").replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 80);
const attemptsName = (project) => path.join("attempts", `${safe(project)}.json`);
const warnedName = (session) => path.join("warned", `${safe(session)}.json`);
export const ATTEMPTS_FOR_MS = 14 * 24 * 3600_000;

export function keepAttempts(project, attempts) {
  const live = (attempts || []).filter((a) => Number.isInteger(a?.id) && (a.review || "live") === "live")
    .map((a) => ({ id: a.id, commands: [...new Set((a.mentions?.commands || []).flatMap(commandKeys)
      .filter((k) => !checks(k)).map(scrub).filter(Boolean))] }))
    .filter((a) => a.commands.length);
  writeJson(attemptsName(project), { at: Date.now(), attempts: live });
  return live;
}

export function keptAttempts(project) {
  const r = readJson(attemptsName(project));
  return r && Date.now() - (r.at || 0) < ATTEMPTS_FOR_MS && Array.isArray(r.attempts) ? r.attempts : [];
}

// A command is about to run. Resolves to { text, notice } to tell the agent before it does, or null (nearly always,
// after one file read): no sign-in, a test run or a look around, nothing tried before with this command, or warned
// about already this session.
export async function beforeCommand({ session, project, command }) {
  const running = commandKeys(command).filter((k) => !checks(k));   // a test run or a look around is never warned about
  if (!credentials() || !running.length) return null;
  const hits = keptAttempts(project).filter((a) => (a.commands || []).some((c) => running.some((k) => sameKey(k, c))));
  if (!hits.length) return null;
  const warned = readJson(warnedName(session))?.ids || [];
  const fresh = hits.filter((a) => !warned.includes(a.id)).slice(0, 2);
  if (!fresh.length) return null;
  let listed;
  try {
    listed = await tool("skills", { project, limit: 50, ...asking(session) }, { timeoutMs: 3000 });
  } catch {
    return null;
  }
  const lines = (Array.isArray(listed?.attempts) ? listed.attempts : [])
    .filter((a) => fresh.some((f) => f.id === a?.id) && typeof a.line === "string" && a.line.trim()).map((a) => a.line.trim());
  writeJson(warnedName(session), { ids: [...warned, ...fresh.map((a) => a.id)], at: Date.now() });
  if (!lines.length) return null;
  return {
    text: "Geniffy: in an earlier session on this project, this command was tried and did not fix what it was run for:\n" +
      lines.join("\n") + "\nIf it is for the same problem, do what worked instead. If this time is different, go ahead " +
      "and say why.",
    notice: `Geniffy: this was tried before on ${project} and did not work.`,
  };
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
  const said = printed(output);
  if (!credentials() || !said.trim()) return null;
  const cmd = scrub(String(command ?? "").trim());
  const sig = errorSig(scrub(said));
  const before = handed(session);
  if (call && before?.call === call) return null;
  // the same error back for the same work, after skills were handed out for it: they did not help this time
  if (before && before.sig === sig && sameWork(cmd, before)) {
    dropHanded(session);
    await sayOutcome(before.ids, false);
  }
  let found = null;
  try {
    found = await tool("skills", { project, error: errorText(said, command, cwd), limit: 2, ...asking(session) }, { timeoutMs: 4000 });
  } catch {
    return null;
  }
  const skills = (Array.isArray(found?.skills) ? found.skills : []).filter((s) => s && typeof s.card === "string" && s.card.trim());
  // Geniffy 3.10: what was tried for an error like this one and did not work, beside what did
  const tried = (Array.isArray(found?.attempts) ? found.attempts : []).filter((a) => a && typeof a.line === "string" && a.line.trim());
  if (!skills.length && !tried.length) return null;
  const parts = [];
  const what = skills.length === 1 ? "a proven fix" : `${skills.length} proven fixes`;
  if (skills.length) {
    setHanded(session, {
      ids: skills.map((s) => s.id).filter(Number.isInteger), command: norm(cmd), sig, ...(call ? { call } : {}),
      commands: [...new Set(skills.flatMap((s) => (s.mentions?.commands || []).map(norm)).filter(Boolean))],
    });
    parts.push(`Geniffy: this project has ${what} for an error like this one, learned in an earlier session where it worked. ` +
      "Check that it fits this error before following it, and say so when it does not.\n\n" +
      skills.map((s) => s.card.trim()).join("\n\n"));
  }
  if (tried.length) {
    parts.push(`${skills.length ? "" : "Geniffy: "}Tried before on this project for an error like this one, and it did not work:\n` +
      tried.map((a) => a.line.trim()).join("\n"));
  }
  return {
    text: parts.join("\n\n"),
    notice: skills.length ? `Geniffy: found ${what} for this error${tried.length ? ", and what did not work" : ""}.`
      : "Geniffy: a fix for an error like this was tried before here and did not work.",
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
  String.raw`\b(command not found|no such file or directory|is not recognized as (an internal or external command|(the|a) name of a cmdlet)|FullyQualifiedErrorId)\b`,
  String.raw`\b([1-9]\d* (failed|errors?)|tests? failed|exit(ed with)? (code|status) [1-9]\d*)\b`,
].join("|"), "i");
export const readsFailed = (text) => FAILED.test(printed(text));

// ── checked against the code on disk ─────────────────────────────────────────────────────────────────────────
export async function repoRoot(cwd) {
  return ((await askGit(cwd || process.cwd(), ["rev-parse", "--show-toplevel"], 2000)).said || "").trim() || null;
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
const ignored = async (f, root) => (await askGit(root, ["check-ignore", "-q", "--", f], 2000)).said !== null;

export async function missingOnDisk(mentions, root, cwd = root) {
  const out = [];
  let tracked = null;
  const isTracked = async (f) => {
    tracked ??= ((await askGit(root, ["ls-files"], 5000)).said || "").split("\n").filter(Boolean);
    return tracked.some((p) => p === f || p.endsWith(`/${f}`));
  };
  for (const raw of mentions?.files || []) {
    const f = relativeFile(raw);
    if (!f) continue;
    const here = [root, cwd].some((base) => base && fs.existsSync(path.join(base, f)));
    if (!here && !(await isTracked(f)) && !(await ignored(f, root))) out.push(raw);
  }
  for (const raw of mentions?.symbols || []) {
    const sym = symbolOf(raw);
    if (!sym) continue;
    // 1 is "not found"; anything else (a timeout, no git) says nothing
    if ((await askGit(root, ["grep", "-q", "-F", "--", sym], 3000)).code === 1) out.push(raw);
  }
  return out;
}

// Checks this project's skills, and its attempts that did not work (Geniffy 3.10), within a time budget, the ones with
// something missing or parked first: a file or name one uses that is gone sets it aside (parked, never handed out),
// found again brings it back, and still gone a day later retires it. One that is live with everything there needs no
// call. A folder that is not a git repository is not checked, and nothing is asked. The attempts left live are kept
// for the warning before a command runs again (keepAttempts).
export async function checkSkills(project, cwd, { most = 30, calls = 5, budgetMs = 4500, session } = {}) {
  const until = Date.now() + budgetMs;
  const root = await repoRoot(cwd);
  if (!root || !credentials()) return { checked: 0, parked: 0, attempts: 0 };
  let listed;
  try {
    listed = await tool("skills", { project, limit: most, ...asking(session) }, { timeoutMs: 3000 });
  } catch {
    return { checked: 0, parked: 0, attempts: 0 };
  }
  const attempts = Array.isArray(listed?.attempts) ? listed.attempts.slice(0, most) : [];
  const due = [], gone = new Set();
  for (const s of [...(Array.isArray(listed?.skills) ? listed.skills : []).slice(0, most), ...attempts]) {
    if (typeof s?.id !== "number" || Date.now() > until) continue;
    const missing = await missingOnDisk(s.mentions, root, cwd);
    if (missing.length) gone.add(s.id);
    if (missing.length || s.review === "parked") due.push({ id: s.id, ok: !missing.length, missing });
  }
  let checked = 0, parked = 0;
  for (const d of due.slice(0, calls)) {
    if (Date.now() > until) break;
    try {
      const out = await tool("check_skill", d, { timeoutMs: Math.max(500, Math.min(2500, until - Date.now())) });
      checked += 1;
      if (out?.review === "parked" || out?.status === "ended") parked += 1;
      else if (out?.review === "live") attempts.forEach((a) => { if (a?.id === d.id) a.review = "live"; });
    } catch {
      // a Geniffy from before skills, or a sign-in that only reads: nothing is set aside
    }
  }
  const kept = keepAttempts(project, attempts.filter((a) => !gone.has(a?.id)));
  // the list as it was read, with what is gone from disk said, for a tool that keeps more of it (Claude Code 0.6)
  return { checked, parked, attempts: kept.length, listed, gone: [...gone] };
}
