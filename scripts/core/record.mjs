// A coding session's turns as Geniffy takes them, the same from every coding tool. What was said, each tool call and
// what came back go as text, secrets removed and long ones cut to their start and their end. Beside them, for the
// person's Sessions page alone, goes what no model reads and no plan counts: the lines an edit changed, a long command
// whole, the tokens used, and where the code stands in git.
// The same file in every Geniffy add-on.
//
//   GENIFFY_EDIT_LINES=off   an edit says which file and how many lines came and went, and never the lines themselves
import { execFile } from "node:child_process";
import os from "node:os";
import { holdsSecrets, printsSecrets, scrub, scrubAll } from "./scrub.mjs";

// ── long text, cut ──────────────────────────────────────────────────────────────────────────────────────
const SAID = 6000, CALL = 400, RESULT = 2000, CODE = 1200;
const WHOLE = 200_000;   // a text longer than this is first brought down to its two ends, so nothing here takes long

const ends = (text) => {
  const s = String(text ?? "");
  return s.length <= WHOLE ? s : `${s.slice(0, WHOLE / 2)}\n[…]\n${s.slice(-WHOLE / 2)}`;
};

// What a command printed, as a person reads it on the screen: without its colour codes and the other marks a terminal
// takes for itself, and a line written over itself (a progress bar) as it stood last. Left in, they fill the room a
// result has, and hide the error that opens a line from whoever looks for it there.
const MARKS = /\u001b(?:\[[0-?]*[ -/]*[@-~]|[\]PX^_][^\u0007\u001b]*(?:\u0007|\u001b\\)|[ -/]*[0-~])|[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;

export function printed(text) {
  const s = String(text ?? "").replace(/[^\n\u0008]\u0008/g, "").replace(MARKS, "");
  if (!s.includes("\r")) return s;
  if (!s.includes("\n")) return s.replace(/\r/g, "\n");
  return s.split("\n").map((line) => {
    let end = line.length;
    while (end && line[end - 1] === "\r") end -= 1;                 // how its line ends, not what was written over
    return line.slice(line.lastIndexOf("\r", end - 1) + 1, end);
  }).join("\n");
}

export function clip(text, n) {
  const s = String(text || "").trim();
  if (s.length <= n) return s;
  const head = Math.floor((n * 2) / 3);
  return `${s.slice(0, head).trimEnd()}\n[… ${s.length - n} characters cut …]\n${s.slice(s.length - (n - head)).trimStart()}`;
}

// A tool's long output, kept as its start and its end and, from what is cut between them, the lines that say which
// error it was (pytest prints "E   app.db.SchemaMismatch: ..." in the middle of a long run), in up to a quarter of the
// room: a failure cut short still says what failed, so Geniffy learns the error and the same error finds its fix.
const ERROR_LINE_IN_OUTPUT = /^\s*E\s{2,}\S|\b\w*(Error|Exception)\b\s*:|^\s*(FAIL(ED)?|ERROR)\b|\bfatal\b|\bpanic\b/i;

export function clipOutput(text, n) {
  const s = String(text || "").trim();
  if (s.length <= n) return s;
  const room = Math.floor(n / 4);
  const head = Math.floor(((n - room) * 2) / 3);
  const tail = n - room - head;
  const errors = [];
  let used = 0;
  for (const raw of s.slice(head, s.length - tail).split("\n")) {
    const line = raw.trim().slice(0, 300);
    if (!line || !ERROR_LINE_IN_OUTPUT.test(line) || errors.includes(line)) continue;
    if (used + line.length + 1 > room) break;
    errors.push(line);
    used += line.length + 1;
  }
  if (!errors.length) return clip(s, n);
  return `${s.slice(0, head).trimEnd()}\n[… ${s.length - head - tail} characters cut; the lines among them that read as errors:]\n` +
    `${errors.join("\n")}\n[…]\n${s.slice(s.length - tail).trimStart()}`;
}

// What the person or the agent said: a long code block keeps its start and its end (code lives in the repository)
export function saidText(text) {
  const code = ends(text).replace(/```[\s\S]*?(?:```|$)/g, (block) => clip(block, CODE));
  return clip(scrub(code).replace(/\n{3,}/g, "\n\n"), SAID);
}

// ── a file, as its project names it ─────────────────────────────────────────────────────────────────────
const slashes = (p) => String(p ?? "").trim().replace(/\\/g, "/").replace(/(?<=.)\/{2,}/g, "/");

// a folder, the ways a tool may write it: C:/Users/me, /c/Users/me (Git Bash), /mnt/c/Users/me (WSL)
function formsOf(dir) {
  const d = slashes(dir).replace(/\/+$/, "");
  if (d.length < 2) return [];
  const drive = d.match(/^([A-Za-z]):\/(.*)$/);
  return drive ? [d, `/${drive[1].toLowerCase()}/${drive[2]}`, `/mnt/${drive[1].toLowerCase()}/${drive[2]}`] : [d];
}

// What follows the project's own folder, or ~/ for a file elsewhere in the home folder: one name on every computer, and
// no save says whose computer it was.
export function placeOf(file, dir) {
  const f = slashes(file);
  const same = process.platform === "win32" ? (s) => s.toLowerCase() : (s) => s;
  const under = (base) => formsOf(base).find((b) => same(f).startsWith(`${same(b)}/`));
  const own = dir && under(dir);
  if (own) return f.slice(own.length + 1);
  const home = under(os.homedir());
  return home ? `~/${f.slice(home.length + 1)}` : f.replace(/^\.\/(?=.)/, "");
}

const PATHS = ["file_path", "filePath", "path", "target_file", "notebook_path", "relative_workspace_path", "filename", "file"];
const pathKey = (input) => PATHS.find((k) => typeof input?.[k] === "string" && input[k].trim());

// ── the lines an edit changed ───────────────────────────────────────────────────────────────────────────
// Geniffy keeps, of one call: 20 files, 12 changes a file, 2,000 characters of what went and of what came in each,
// 8,000 in all. Past that the lines are only counted, so they are not sent.
const MOST_FILES = 20, MOST_HUNKS = 12, SIDE = 2000, ALL_SIDES = 8000, ROOM = 18_000, COMMAND = 4000;
const EDITS = new Set(["edit", "multiedit", "write", "notebookedit", "apply_patch", "edit_file", "write_file", "create_file",
  "str_replace_editor", "str_replace_based_edit_tool", "strreplace", "search_replace", "replace", "patch", "applypatch",
  "write_to_file", "replace_in_file", "insert_edit_into_file", "editnotebook", "edit_notebook", "delete", "delete_file"]);
const bare = (name) => String(name || "").split("__").pop().trim().toLowerCase();
export const isEdit = (name) => EDITS.has(bare(name));

const rows = (s) => (s.endsWith("\n") ? s.slice(0, -1).split("\n") : s ? s.split("\n") : []);
const plain = (s) => String(s ?? "").replace(/\r\n/g, "\n");

// how many lines came and how many went, the ones that stayed left out
export function linesChanged(was, now) {
  const a = rows(plain(was)), b = rows(plain(now));
  let s = 0, e = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s += 1;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e += 1;
  const x = a.slice(s, a.length - e), y = b.slice(s, b.length - e);
  if (!x.length || !y.length || x.length * y.length > 4_000_000) return { added: y.length, removed: x.length };
  let before = new Uint32Array(y.length + 1), here = new Uint32Array(y.length + 1);
  for (const line of x) {
    for (let j = 1; j <= y.length; j += 1) here[j] = line === y[j - 1] ? before[j - 1] + 1 : Math.max(before[j], here[j - 1]);
    [before, here] = [here, before];
  }
  return { added: y.length - before[y.length], removed: x.length - before[y.length] };
}

// one file's change from what was there and what is there now, a pair for each place: { path, added, removed, hunks }
export function changeOf(path, pairs) {
  let added = 0, removed = 0;
  for (const [was, now] of pairs) {
    const n = linesChanged(was, now);
    added += n.added;
    removed += n.removed;
  }
  return { path, added, removed, hunks: pairs.map(([was, now]) => ({ was: plain(was), now: plain(now) })) };
}

// a patch's files with their lines: the "*** Update File:" form, or a unified diff
export function changesInPatch(text) {
  const files = [];
  let cur = null, was = [], now = [];
  const hunk = () => {
    if (cur && was.join("\n") !== now.join("\n")) cur.hunks.push({ was: was.join("\n"), now: now.join("\n") });
    was = [];
    now = [];
  };
  const start = (path) => {
    hunk();
    cur = { path: path.trim(), added: 0, removed: 0, hunks: [] };
    files.push(cur);
  };
  const lines = rows(plain(text));
  lines.forEach((row, i) => {
    const named = row.match(/^\*\*\* (?:Update|Add|Delete) File: (.+)/);
    if (named) start(named[1]);
    else if (row.startsWith("*** ")) return;                                       // Begin Patch, Move to, End of File
    else if (row.startsWith("--- ") && lines[i + 1]?.startsWith("+++ ")) {
      const name = (l) => l.slice(4).split("\t")[0].trim().replace(/^[ab]\//, "");
      start(name(lines[i + 1]) === "/dev/null" ? name(row) : name(lines[i + 1]));
    } else if (row.startsWith("+++ ") && lines[i - 1]?.startsWith("--- ")) return;
    else if (row.startsWith("@@")) hunk();
    else if (!cur) return;
    else if (row.startsWith("+")) {
      now.push(row.slice(1));
      cur.added += 1;
    } else if (row.startsWith("-")) {
      was.push(row.slice(1));
      cur.removed += 1;
    } else if (row.startsWith(" ") || !row) {
      was.push(row.slice(1));
      now.push(row.slice(1));
    }
  });
  hunk();
  return files;
}

const OLD = ["old_string", "oldString", "old_str", "old_text"], NEW = ["new_string", "newString", "new_str", "new_text", "new_source"];
const CONTENT = ["content", "contents", "file_text", "fileText"], PATCH = ["patch", "input", "patchText", "patch_text", "diff"];
const first = (o, keys) => keys.map((k) => o?.[k]).find((v) => typeof v === "string");
const isPatch = (s) => typeof s === "string" && (s.includes("*** ") || s.includes("\n+++ ") || s.startsWith("--- "));

// what a call to an editing tool asks to change, read from its input
export function changesIn(input) {
  if (typeof input === "string") return isPatch(input) ? changesInPatch(input) : [];
  const patch = PATCH.map((k) => input?.[k]).find(isPatch);
  if (patch) return changesInPatch(patch);
  const path = input?.[pathKey(input)];
  if (!path) return [];
  const pair = (o) => (first(o, OLD) !== undefined || first(o, NEW) !== undefined ? [[first(o, OLD) || "", first(o, NEW) || ""]] : []);
  const pairs = Array.isArray(input.edits) ? input.edits.flatMap(pair) : pair(input);
  if (!pairs.length && first(input, CONTENT) !== undefined) pairs.push(["", first(input, CONTENT)]);
  return pairs.length ? [changeOf(path, pairs)] : [];
}

// whole lines up to the most Geniffy keeps of one side, and how many more there were
function side(text) {
  const all = rows(text).length;
  // cut before it is cleaned (a file can be very long), at the end of a line so no secret is cut in two
  const some = text.length > SIDE * 4 ? text.slice(0, text.lastIndexOf("\n", SIDE * 4) + 1 || SIDE * 4) : text;
  const clean = scrub(some);
  if (clean.length <= SIDE && some === text) return clean;
  const room = SIDE - 26;
  const at = clean.length > room ? clean.lastIndexOf("\n", room) : clean.length;
  const kept = clean.slice(0, at > 0 ? at : room).replace(/\n$/, "");
  const more = Math.max(1, all - rows(kept).length);
  return `${kept}\n… ${more.toLocaleString("en-US")} more ${more === 1 ? "line" : "lines"}`;
}

export const linesOff = () => /^(?:off|no|none|false|0)$/i.test(String(process.env.GENIFFY_EDIT_LINES || "").trim());

// The changes as they are sent: paths as the project names them, secrets out, what Geniffy would not keep left out. A
// file that holds secrets says how many lines changed and never one of them.
export function editDetail(changes, dir) {
  let left = ALL_SIDES;
  const files = changes.filter((c) => c?.path).slice(0, MOST_FILES).map((c) => {
    const hunks = [];
    for (const h of linesOff() || holdsSecrets(c.path) ? [] : c.hunks.slice(0, MOST_HUNKS)) {
      const was = side(h.was), now = side(h.now);
      if (was === now) continue;
      if (was.length + now.length > left) break;
      left -= was.length + now.length;
      hunks.push({ was, now });
    }
    return { path: placeOf(c.path, dir).slice(0, 300), added: c.added, removed: c.removed, hunks };
  });
  if (!files.length) return null;
  const detail = { files };
  for (let i = files.length - 1; i >= 0 && JSON.stringify(detail).length > ROOM;) {
    if (files[i].hunks.length) files[i].hunks.pop();
    else i -= 1;
  }
  return detail;
}

// ── a tool's call, and what came back ───────────────────────────────────────────────────────────────────
function compact(value) {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return String(value);
  }
}

const commandIn = (input) => {
  if (!input || typeof input !== "object" || pathKey(input)) return null;   // an editor tool's "command" is "view" or "create"
  const c = input.command ?? input.cmd;
  return typeof c === "string" ? c : Array.isArray(c) ? c.map(String).join(" ") : null;
};

// Every file a call names that holds secrets: nothing in it or about its lines is sent.
const secretFile = (input) => {
  const key = pathKey(input);
  if (key) return holdsSecrets(input[key]);
  const patch = typeof input === "string" ? input : PATCH.map((k) => input?.[k]).find(isPatch);
  return isPatch(patch) && changesInPatch(patch).some((c) => holdsSecrets(c.path));
};

// { role: "tool_call", name, content, tool_call_id, detail }. changes: what the tool itself says it changed, when it
// does, instead of what its input asks for.
export function toolCall({ id, name, input, dir, changes }) {
  const key = pathKey(input);
  let shown = input ?? "";
  if (secretFile(input) || (linesOff() && isEdit(name))) {
    shown = key ? { [key]: placeOf(input[key], dir) }
      : changesIn(input).map((c) => `*** Update File: ${placeOf(c.path, dir)}`).join("\n");
  } else if (key) {
    shown = { ...input, [key]: placeOf(input[key], dir) };
  }
  // a plan the person is asked to agree to is worth more room than a command
  const most = bare(name) === "exitplanmode" ? RESULT : CALL;
  const content = clip(scrub(ends(compact(scrubAll(shown)))), most) || "(no input)";
  const command = commandIn(input);
  const whole = command === null ? "" : scrub(ends(command).trim());
  const detail = isEdit(name) ? editDetail(changes?.length ? changes : changesIn(input), dir)
    : whole.length > 200 ? { command: whole.slice(0, COMMAND) } : null;
  return { role: "tool_call", name: name || "tool", content, ...(id ? { tool_call_id: String(id).slice(0, 200) } : {}),
           ...(detail ? { detail } : {}) };
}

// { role: "tool", name, content, tool_call_id }. What a command that prints a secret printed is not sent, nor the lines
// of a file that holds secrets; that it failed, and how, is.
export function toolResult({ id, name, input, output, failed = false }) {
  const command = commandIn(input);
  const hidden = failed ? null
    : secretFile(input) || (command !== null && printsSecrets(command)) ? "(not sent: it holds secrets)"
    : linesOff() && isEdit(name) ? "(lines not sent)" : null;
  const said = pathKey(input) ? ends(output) : printed(ends(output));        // a file's text is its own
  const text = hidden || clipOutput(scrub(said), RESULT) || "(no output)";
  return { role: "tool", name: name || "tool", content: failed && !text.startsWith("Failed:") ? `Failed: ${text}` : text,
           ...(id ? { tool_call_id: String(id).slice(0, 200) } : {}) };
}

// ── the tokens used ─────────────────────────────────────────────────────────────────────────────────────
// Added up by model as { input, cache_read, cache_write, cache_write_1h, output }: input is what was not read from the
// cache. A prompt past the length some models price apart goes under "long" (Claude 100,000 tokens, others 272,000).
const USED = ["input", "cache_read", "cache_write", "cache_write_1h", "output"];
const count = (n) => (Number.isFinite(n) && n > 0 ? Math.round(n) : 0);

export function addUse(total, model, used) {
  const name = String(model || "").trim();
  if (!name || !USED.some((k) => count(used?.[k]))) return total;
  const prompt = count(used.input) + count(used.cache_read) + count(used.cache_write) + count(used.cache_write_1h);
  total[name] ??= {};
  const row = prompt > (/claude|anthropic/i.test(name) ? 100_000 : 272_000) ? (total[name].long ??= {}) : total[name];
  for (const k of USED) if (count(used[k])) row[k] = (row[k] || 0) + count(used[k]);
  return total;
}

// two such totals as one
export function joinUse(a, b) {
  const out = structuredClone(a || {});
  for (const [model, row] of Object.entries(b || {})) {
    const into = (out[model] ??= {});
    for (const k of USED) if (row[k]) into[k] = (into[k] || 0) + row[k];
    if (row.long) {
      into.long ??= {};
      for (const k of USED) if (row.long[k]) into.long[k] = (into.long[k] || 0) + row.long[k];
    }
  }
  return out;
}

// ── put together into calls ─────────────────────────────────────────────────────────────────────────────
// The memory server takes at most 400 messages, 300,000 characters and 1 MB in one call, and keeps 200,000 characters
// of changed lines from it; these leave room for one more message of any kind.
const CALL_MESSAGES = 280, CALL_CHARS = 200_000, CALL_BESIDE = 170_000, CALL_BYTES = 700_000;

export function weigher() {
  let messages = 0, chars = 0, beside = 0, bytes = 0;
  return {
    add(m) {
      messages += 1;
      chars += m.content.length + 50;
      beside += m.detail ? JSON.stringify(m.detail).length : 0;
      bytes += Buffer.byteLength(JSON.stringify(m));
    },
    full: () => messages >= CALL_MESSAGES || chars >= CALL_CHARS || beside >= CALL_BESIDE || bytes >= CALL_BYTES,
  };
}

export function batches(messages) {
  const out = [];
  let cur = [], w = weigher();
  for (const m of messages) {
    cur.push(m);
    w.add(m);
    if (w.full()) {
      out.push(cur);
      cur = [];
      w = weigher();
    }
  }
  if (cur.length) out.push(cur);
  return out;
}

// Something worth a save: more than a word or two from either of them, or anything a tool did.
export const worthSaving = (messages) => messages.some((m) => m.role === "tool_call" ||
  ((m.role === "user" || m.role === "assistant") && m.content.replace(/\[secret removed\]/g, "").trim().length >= 12));

// ── where the code stands ───────────────────────────────────────────────────────────────────────────────
// A remote as host/owner/name: a user, token or password in it never leaves this computer.
export function cleanRemote(url) {
  const s = String(url || "").trim();
  if (!s) return undefined;
  return s.replace(/^([a-z+]+:\/\/)[^@/]+@/i, "$1").replace(/^[^@/:]+@([^:/]+):/, "$1:");
}

// What a git command says, or null with the code it ended with. Waited for, never in the way: some coding tools run the
// add-on inside themselves, where a wait would stop the screen, and an error nobody caught would end the tool itself.
export const askGit = (cwd, args, timeout = 1500) => new Promise((ok) => {
  try {
    const child = execFile("git", ["-C", cwd, ...args], { timeout, encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024 },
                           (err, out) => ok({ said: err ? null : String(out), code: err ? err.code : 0 }));
    child.stdin?.on?.("error", () => {});
    child.stdin?.end?.();
  } catch (err) {
    ok({ said: null, code: err.code });            // a name no program can be given: one with a zero byte in it
  }
});
const git = async (cwd, args) => ((await askGit(cwd, args)).said || "").trim();

// The commit the folder is on, where the repository lives, the branch, and the commits made since `since`, the { head,
// at } of the last look: those the history did not hold then and that are later than it, so a pull or another branch
// brings in nobody else's. Read from git, a second or so at most each; null for a folder that is not a repository.
export async function gitInfo(cwd, since) {
  if (!cwd) return null;
  const head = await git(cwd, ["rev-parse", "HEAD"]);
  if (!/^[0-9a-f]{40}$/.test(head)) return null;
  const [url, branch] = await Promise.all([git(cwd, ["remote", "get-url", "origin"]), git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"])]);
  const remote = cleanRemote(url);
  let commits = [];
  const last = since?.head || "", from = Date.parse(since?.at || "") - 1000;   // git keeps whole seconds
  if (last !== head && /^[0-9a-f]{40}$/.test(last)) {
    commits = (await git(cwd, ["log", "--format=%H%x09%cI%x09%s", "-n", "20", `${last}..${head}`])).split("\n")
      .filter(Boolean).map((l) => {
        const [sha, at, ...subject] = l.split("\t");
        return { sha, at, subject: scrub(subject.join("\t")).slice(0, 200) };
      }).filter((c) => !(Date.parse(c.at) < from)).reverse();
  }
  return { head, ...(remote ? { remote } : {}), ...(branch && branch !== "HEAD" ? { branch } : {}), commits };
}
