// One save: what a session gained since its last one, sent to Geniffy. It runs as a process of its own (outbox.mjs), so
// no hook waits for it and closing the coding tool does not cut it off.
//   node save.mjs turns/<session>.<time>.job.json …
//
//   - One save at a time for a session: two turns that end close together never send the same lines twice.
//   - It goes in parts the memory server takes, each with its own tokens, and the place is kept after each one: when the
//     network fails halfway, the next save sends only what is left, and no token is counted twice.
//   - A turn with nothing in it yet (a "hi", an answer of a word) waits and goes with the next one.
//   - A save that failed stays a job, and is tried again when a session starts (outbox.mjs).
// The same file in every Geniffy add-on. What a session's own file says is read by transcript.mjs, each tool's own.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  HOME, TOOL, TOOL_NAME, addonVersion, cursorOf, exchange, jobs, keepCursor, projectName, readJson, removeFile, safe,
  places, sessionHead, setSessionHead, setState, tool, writeJson,
} from "./lib.mjs";
import { remove, take } from "./files.mjs";
import { linesFrom, placeOfSave, sizeOf } from "./lines.mjs";
import { addUse, gitInfo, joinUse, weigher, worthSaving } from "./record.mjs";
import { COUNTS, entryOf, reader, says, subagentUse } from "./transcript.mjs";

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

// ── one at a time ───────────────────────────────────────────────────────────────────────────────────────
// A folder stands for the turn to save, touched every few seconds while it is held. One nobody touched for half a
// minute was left by a process that died, and is taken over. null: another save is still at it after two minutes.
const BEAT_MS = 5000, DEAD_MS = 30_000, WAIT_MS = 120_000;

async function hold(session) {
  const lock = path.join(HOME, "locks", safe(session));
  fs.mkdirSync(path.dirname(lock), { recursive: true, mode: 0o700 });
  for (const until = Date.now() + WAIT_MS; !take(lock);) {
    try {
      if (Date.now() - fs.statSync(lock).mtimeMs > DEAD_MS) remove(lock);
    } catch {}
    if (Date.now() > until) return null;
    await sleep(120);
  }
  const beat = setInterval(() => {
    try {
      fs.utimesSync(lock, new Date(), new Date());
    } catch {}
  }, BEAT_MS);
  beat.unref?.();
  return () => {
    clearInterval(beat);
    try {
      remove(lock);
    } catch {}
  };
}

// ── what is new ─────────────────────────────────────────────────────────────────────────────────────────
// A session's file is written a moment behind: wait until it holds the agent's last words, three seconds at most. What
// comes later goes with the next save. job.wait: a moment first, where hooks that run side by side write the file.
async function written(job) {
  if (job.wait) await sleep(Math.min(Number(job.wait) || 0, 3000));
  const wanted = String(job.last || "").replace(/\s+/g, " ").trim().slice(0, 200), cursor = cursorOf(job.session);
  let seen = -2;
  for (const until = Date.now() + 3000; Date.now() < until; await sleep(80)) {
    const size = sizeOf(job.transcript);
    if (size >= 0 && !wanted) return;
    if (size < 0 || size === seen) continue;
    seen = size;
    const { at } = placeOfSave(job.transcript, cursor);
    for (const line of linesFrom(job.transcript, at)) {
      const e = entryOf(line.text);
      if (e && says(e, wanted)) return;
    }
  }
}

async function saveTranscript({ session, transcript, dir, cwd, event }, into) {
  const project = projectName(dir);
  let cursor = cursorOf(session);
  const { at, since = "", partly = false } = placeOfSave(transcript, cursor);
  const after = cursor?.after || "", noCount = partly || cursor?.partly === true, counted = COUNTS && !noCount;
  const now = new Date().toISOString();
  const read = reader({ dir, open: cursor?.open });
  const ids = new Set(cursor?.ids || []);          // the answers whose tokens were counted already
  let first = true, waiting = null;
  let part = { messages: [], use: {}, weight: weigher() };

  // a part as it goes, with where the place will be once it went
  const closed = (stop) => ({ ...part, stop, info: { ...read.info }, open: read.open(), ids: [...ids].slice(-20) });

  const send = async (p, finished) => {
    const since = sessionHead(session);
    const repo = first ? (await gitInfo(dir, since)) || (cwd && cwd !== dir ? await gitInfo(cwd, since) : null) : null;
    // the sub-agents' tokens go with the first part: none of their own lines are in this file
    const inside = first && counted ? subagentUse(transcript, cursor?.subs, now) : {};
    const branch = p.info.branch || repo?.branch;
    const meta = {
      tool: TOOL, addon: addonVersion(),
      ...(p.info.version ? { tool_version: p.info.version } : {}), ...(p.info.model ? { model: p.info.model } : {}),
      ...(branch ? { branch } : {}), ...(counted ? { usage: joinUse(p.use, inside) } : {}),
      ...(repo ? { head: repo.head, ...(repo.remote ? { remote: repo.remote } : {}), ...(repo.commits.length ? { commits: repo.commits } : {}) } : {}),
      ...(finished ? { finished: true } : {}),
    };
    await tool("remember", { messages: p.messages, title: `${TOOL_NAME}: ${project}`, project, session, session_meta: meta }, { timeoutMs: 30_000, at: into });
    cursor = keepCursor(session, { ...p.stop, ids: p.ids, open: p.open, subs: now, ...(noCount ? { partly: true } : {}) }, cursor?.at);
    if (repo) setSessionHead(session, repo.head, now);
    first = false;
  };

  let time = cursor?.time || "", end = at;
  for (const line of linesFrom(transcript, at)) {
    end = line.end;
    const e = entryOf(line.text);
    if (!e) continue;
    const said = typeof e.timestamp === "string" ? e.timestamp : "";
    const { messages, use } = read.read(e);          // read even when it is not sent: whose result comes next is in it
    if (said && ((since && said <= since) || (after && said <= after))) continue;
    if (said) time = said;
    if (messages.length && waiting) {
      await send(waiting, false);
      waiting = null;
    }
    if (use && !ids.has(use.id)) {
      ids.add(use.id);
      addUse(part.use, use.model, use.used);
    }
    for (const m of messages) {
      part.messages.push(m);
      part.weight.add(m);
    }
    if (part.weight.full()) {
      waiting = closed({ bytes: end, time });
      part = { messages: [], use: {}, weight: weigher() };
    }
  }
  const finished = event === "Stop";                 // not when an error, the person or a closed window ended it
  if (worthSaving(part.messages)) {
    if (waiting) await send(waiting, false);
    await send(closed({ bytes: end, time }), finished);
  } else if (waiting) {
    await send(waiting, finished);
  }
  if (first) return;                                 // nothing new, or nothing worth a save yet
  setState({ last_saved_at: new Date().toISOString(), last_saved_project: project, last_error: null });
}

// Where the session has no file of its own: the turn's prompts and the agent's last words.
async function saveTurn({ session, dir, cwd, prompts, last }, into) {
  const messages = exchange(prompts || [], last);
  if (!messages) return;
  const project = projectName(dir), now = new Date().toISOString();
  const repo = (await gitInfo(dir, sessionHead(session))) || (await gitInfo(cwd, sessionHead(session)));
  const meta = { tool: TOOL, addon: addonVersion(), finished: true,
                 ...(repo ? { head: repo.head, ...(repo.branch ? { branch: repo.branch } : {}), ...(repo.remote ? { remote: repo.remote } : {}),
                              ...(repo.commits.length ? { commits: repo.commits } : {}) } : {}) };
  await tool("remember", { messages, title: `${TOOL_NAME}: ${project}`, project, session, session_meta: meta }, { timeoutMs: 30_000, at: into });
  if (repo) setSessionHead(session, repo.head, now);
  setState({ last_saved_at: new Date().toISOString(), last_saved_project: project, last_error: null });
}

// A save goes on from where the last one stopped, so it sends what an earlier one of the session could not as well:
// those jobs are done with.
function sentWith(session, name) {
  for (const other of jobs()) {
    const job = other === name ? null : readJson(other);
    if (job?.session === session && job.failed && job.transcript) removeFile(other);
  }
}

export async function save(name) {
  const job = readJson(name);
  if (!job?.session) return removeFile(name);
  // sent with the sign-in of the place its session saved into when it was made, wherever this runs; one from an older
  // add-on, with its folder's. Worked out here alone: an app that runs saves inside itself (OpenCode) may be working in
  // another folder meanwhile.
  const into = places.whereSaves(job.dir, job.place ? { place: job.place } : {});
  let free = null;
  try {
    free = await hold(job.session);
    if (!free) throw new Error("Another save of this session was still under way.");
    if (job.transcript) await written(job);
    if (job.transcript && sizeOf(job.transcript) >= 0) {
      await saveTranscript(job, into);
      sentWith(job.session, name);
    } else if (!(cursorOf(job.session)?.bytes > 0)) {
      await saveTurn(job, into);
    }
    removeFile(name);
  } catch (err) {
    const failed = new Date().toISOString();
    if (job.transcript && sizeOf(job.transcript) >= 0) sentWith(job.session, name);   // this one stands for them now
    setState({ last_error: `${failed} ${err.message}` });
    writeJson(name, { ...job, failed });
  } finally {
    free?.();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  for (const name of process.argv.slice(2)) await save(String(name));
  process.exit(0);   // not kept open by the connection to Geniffy
}
