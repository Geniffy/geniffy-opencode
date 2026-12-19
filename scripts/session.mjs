// What the add-on does at each moment of a session, the same in both versions of OpenCode. v1.mjs and v2.mjs tell it when
// a moment comes and put what it says where their version takes it:
//
//   a session opens    noteFor    the words its system prompt opens with: Geniffy's briefing for this project
//   a prompt           asked      "geniffy login" and the rest, done here; or what earlier sessions learned that bears on it
//   a command ended    ran        beside an error, the fix this project proved for it, and what was tried and did not work
//   a file was opened  opened     what the project's rules and failed attempts say about it, before the agent changes it
//   a turn is over     over       what was written down of it (core/transcript.mjs), saved in the background
//
// One of these is made for each folder OpenCode works in, all of them in OpenCode's own process. 0.6: each does its work
// with the sign-in of the place its folder saves into, the person's own memory or a team's (core/places.mjs).
import path from "node:path";
import { command, run } from "./core/commands.mjs";
import {
  MCP_URL, aboutPlaces, apiKey, canSave, credentials, forFolder, jobsWaiting, offLine, placeName, places, projectName, readJson,
  removeFile, safe, setSessionHead, setState, state, sweepTurns, where, workIn, writeJson,
} from "./core/lib.mjs";
import { opening, recall } from "./core/memory.mjs";
import { beforeEdit, keepKnown, keepNotes, notesOf, recallForPrompt } from "./core/moments.mjs";
import { handOver, sendWaiting, settled } from "./core/outbox.mjs";
import { gitInfo } from "./core/record.mjs";
import { checkSkills, onFailure, onSuccess, readsFailed } from "./core/skills.mjs";
import { logOf } from "./core/transcript.mjs";

// ── small things both versions use ──────────────────────────────────────────────────────────────────────
// OpenCode ends a prompt whose add-on threw, so nothing that it calls ever does.
export const safely = (fn) => async (...given) => {
  try {
    return await fn(...given);
  } catch {
    return undefined;
  }
};

// what a promise comes to, or nothing once so many milliseconds went by
export function within(ms, promise) {
  let timer;
  return Promise.race([promise, new Promise((ok) => { timer = setTimeout(ok, ms); })]).finally(() => clearTimeout(timer));
}

// a map that forgets its oldest, so an OpenCode left open for weeks holds no more than it needs
export function keep(map, name, value, most = 500) {
  map.delete(name);
  map.set(name, value);
  while (map.size > most) map.delete(map.keys().next().value);
  return value;
}

// The folder a project is in. OpenCode gives "/" as the repository of a folder that is in none.
export function folderOf(repository, folder) {
  const here = folder || process.cwd();
  return repository && path.parse(repository).root !== repository ? repository : here;
}

// whether an MCP server in the person's settings is Geniffy's, under whatever name
export const isGeniffy = (server) => /^https:\/\/api\.geniffy\.com\/mcp\b/.test(String(server?.url || "")) || server?.url === MCP_URL;

// what the model is told of a Geniffy command the add-on did itself. Neither it nor the answer to it is saved.
export const HANDLED = "(The Geniffy plugin handled";
export const handledNote = ({ name, answer }) => `${HANDLED} "geniffy ${name}" itself. What came of it: ${answer}) ` +
  "Tell the person that in a sentence or two, and do nothing else.";

// What was added to a tool's output is Geniffy's, not the tool's, so it is cut again before the output is saved.
const ADDED = ["this project has ", "Tried before on this project ", "before you change "].map((words) => `\n\nGeniffy: ${words}`);
export const withAdded = (output, text) => `${output}\n\n${text}`;
export function withoutAdded(output) {
  const text = String(output ?? ""), at = Math.max(...ADDED.map((words) => text.lastIndexOf(words)));
  return at < 0 ? text : text.slice(0, at);
}

// The Geniffy commands as OpenCode lists them when the person types "/"
export const COMMANDS = {
  login: "Connect your Geniffy memory", status: "Show where your Geniffy memory stands",
  pause: "Stop saving to Geniffy for now", resume: "Save to Geniffy again", logout: "Sign out of Geniffy on this computer",
};

// ── how far a session was read ──────────────────────────────────────────────────────────────────────────
// { id, at, read }: the last message written down, or the first one to write down (read: false). A session has no mark
// while saving is off, and gets one with the next prompt after that: what was said meanwhile is never saved.
const markFile = (session) => path.join("seen", `${safe(session)}.json`);
export const markOf = (session) => readJson(markFile(session));
export const setMark = (session, mark) => writeJson(markFile(session), mark);
export const dropMark = (session) => removeFile(markFile(session));

// ── one folder's Geniffy ────────────────────────────────────────────────────────────────────────────────
// Worked out once for each session, so its system prompt stays the same and the model's cache of it holds. Anew for a
// session nobody touched for a while, for one that opened signed out once there is a sign-in, and when Geniffy did not
// answer.
const UNUSED_MS = 4 * 3600_000, MISSED_MS = 60_000;

// Two ways to put a line in front of the person: show(line, variant, session) for one they are to see, and hint(line,
// variant, session) for what Geniffy did as it happened (core/labels.mjs), where there is a place on the screen for it.
export function geniffy({ dir, show = () => {}, hint = () => {} }) {
  const project = projectName(dir), notes = new Map();
  // Everything is done for this folder, with the sign-in of the place it saves into, whatever other folders OpenCode works
  // in meanwhile.
  const here = (fn) => forFolder(dir, fn);

  // Whether what happens in this folder is saved: asked at every step of a session, so read at most once a second.
  let saving = { at: 0, yes: false };
  const canSaveHere = () => {
    if (Date.now() - saving.at > 1000) saving = { at: Date.now(), yes: here(canSave) };
    return saving.yes;
  };

  // What the person is told: a team's sign-in that ended, and where a folder saves the first time it is used on a
  // computer signed in to more than one place, each once; and, signed out or off in this folder, a reminder once a day.
  // A session's first prompt and the opening of the session are worked on at once, so the sign-in either of them finds
  // ended is said by whichever tells first, and is the day's reminder: never a second line beside it.
  function tell(session, { daily = false } = {}) {
    const { once } = aboutPlaces(where());
    const now = places.whereSaves(dir), off = !apiKey() && !now.file;   // as it is now, whatever the other found
    const today = new Date().toISOString().slice(0, 10);
    if ((daily || (off && once.length)) && state().reminded_on !== today) {
      setState({ reminded_on: today });
      if (!once.length && off) once.push(offLine(now));
    }
    for (const line of once) show(line, /^Geniffy saves this folder/.test(line) ? "info" : "warning", session);
  }

  // a Geniffy command, done here. Resolves to what came of it. prompt: what was typed, for one with words of its own
  const done = (session, name, prompt = "") => here(() => {
    saving.at = 0;
    return run(name, { here: true, dir, prompt, signedIn: (how) => show(how.message, how.ok ? "success" : "warning", session) });
  });

  const open = (session) => here(async () => {
    sweepTurns();
    workIn(dir, { pin: true });   // the place this folder saves into, kept from its first session on
    if (canSave()) {
      sendWaiting();   // what could not be sent when an earlier turn ended
      // the commit the folder is on, so the first save can say which ones the session made
      const head = jobsWaiting(session) ? null : (await gitInfo(dir))?.head;
      if (head) setSessionHead(session, head);
    }
    // the project's skills are checked against the code on disk first, so one for code that has gone is never handed out
    const looked = await checkSkills(project, dir, { session }).catch(() => null);
    if (looked?.listed) keepKnown(project, looked.listed, looked.gone);
    const told = await recall(dir, session);
    tell(session, { daily: !told.signedIn });
    // what the session opened with, in the words of every agent (core/labels.mjs); that Geniffy did not answer, once a
    // session however often it is asked again
    if (!(told.missed && notesOf(session).unreachable)) {
      for (const line of opening(told)) hint(line, told.missed ? "warning" : "info", session);
    }
    if (told.missed) keepNotes(session, { unreachable: true });
    return told;
  });

  function noteFor(session) {
    const now = Date.now(), signedIn = here(() => Boolean(credentials())), had = notes.get(session);
    const good = had && now - had.used < UNUSED_MS && (had.signedIn || !signedIn) && !(had.missed && now - had.at > MISSED_MS);
    const one = good ? had : keep(notes, session, { at: now, signedIn });
    one.used = now;
    one.text ??= open(session).then((told) => {
      one.missed = told.missed === true;
      return told.text;
    }, () => {
      one.missed = true;
      return "";
    });
    return one.text;
  }

  // What to add to a prompt: { name, answer } for a Geniffy command, done here, { text } for what was learned before that
  // bears on it, or null. typed: what the person typed, where the prompt is what a command of theirs stands for.
  const asked = (session, prompt, typed = prompt) => here(async () => {
    const name = command(prompt);
    if (name) return { name, answer: await done(session, name, prompt) };
    const opening = noteFor(session);   // begun now, so the system prompt waits less for it
    workIn(dir, { pin: true });
    const told = await recallForPrompt({ session, project, prompt: typed });
    await within(15_000, opening);      // what the session opened with is said first (the model waits for it anyway)
    if (told?.notice) hint(told.notice, "info", session);
    tell(session);      // a team's sign-in that ended as this prompt asked, said at once
    return told;
  });

  // What to add to a command's output, or null. code: how it ended, where that is known
  const ran = (session, { command: line, output, code, call }) => here(async () => {
    const failed = (Number.isInteger(code) && code !== 0) || readsFailed(output);   // one piped through tail ends at zero
    if (!failed) {
      await onSuccess({ session, command: line });
      return null;
    }
    const told = await onFailure({ session, project, command: line, output: output || `exit code ${code}`, call, cwd: dir });
    if (told) hint(told.notice, "info", session);
    return told?.text || null;
  });

  // What to add to what the agent sees of a file, or null
  const opened = (session, files) => here(async () => {
    for (const file of files) {
      const told = await beforeEdit({ session, project, file, cwd: dir });
      if (!told) continue;
      hint(told.notice, "info", session);
      return told.text;
    }
    return null;
  });

  // event: "Stop" when the agent finished, "StopFailure" when an error or the person stopped it, "SessionEnd" when
  // OpenCode was closed. place: where the session saves now, so a save sent later goes there too.
  const over = (session, event = "Stop") => here(() => {
    const at = workIn(dir, { pin: true });
    return handOver({ session, transcript: logOf(session), dir, cwd: dir, event,
                      ...(apiKey() ? {} : { place: { id: at.id || null, name: placeName(at) } }) });
  });

  return { project, noteFor, done, asked, ran, opened, over, saving: canSaveHere };
}

// As OpenCode closes: the saves under way are waited for, and on a server, which may be switched off a moment later,
// a little longer. One that is cut off is sent when OpenCode runs again.
export const closing = () => settled(apiKey() ? 15_000 : 8000);
