// The small files an add-on keeps on this computer, read and written by processes that run side by side: several hooks
// and a save can want the same one at the same moment.
// Windows does not replace or remove a file that another program has open just then (a hook reading it, a virus scanner),
// nor make a folder that is being removed, and says EPERM or EBUSY. It passes in milliseconds, so each is tried again for
// a while. Given up at once, a renewed sign-in could be lost, and Geniffy ends a sign-in whose old renewal is used a second
// time; or the place a save had stopped, and the same turns went twice.
// The same file in every Geniffy add-on.
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const BUSY = new Set(["EPERM", "EACCES", "EBUSY"]);
const clock = new Int32Array(new SharedArrayBuffer(4));
const moment = (ms) => Atomics.wait(clock, 0, 0, ms);

// what a file holds as JSON; null when there is none, or it is not JSON
export function read(file) {
  for (let tries = 0; ; tries += 1) {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (err) {
      if (err.code === "ENOENT" || tries === 3) return null;
      moment(15);
    }
  }
}

// Written whole and then renamed into place, so a reader never sees half a file, and readable only by this user where the
// system allows it.
export function write(file, value) {
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  let why = null;
  for (let tries = 0; tries < 30; tries += 1) {
    try {
      return fs.renameSync(tmp, file);
    } catch (err) {
      why = err;
      if (!BUSY.has(err.code)) break;
      moment(10 + tries);                         // three quarters of a second in all
    }
  }
  try {
    if (!BUSY.has(why.code)) throw why;
    fs.copyFileSync(tmp, file);                   // still open somewhere: written over where it is
  } finally {
    remove(tmp);
  }
}

export function remove(file) {
  fs.rmSync(file, { recursive: true, force: true, maxRetries: 10, retryDelay: 15 });
}

// ── one at a time ───────────────────────────────────────────────────────────────────────────────────────
// A folder stands for the turn to do something: whoever makes it has it. false: another process does.
const HELD = new Set(process.platform === "win32" ? ["EEXIST", ...BUSY] : ["EEXIST"]);

export function take(lock) {
  try {
    fs.mkdirSync(lock);
    return true;
  } catch (err) {
    if (!HELD.has(err.code)) throw err;
    return false;
  }
}

// A file read, changed and written back while no other process does the same. It takes milliseconds, so a turn that began
// two seconds ago was left by a process that died, and is taken over. Nothing waits longer than ten.
export function alone(lock, change) {
  fs.mkdirSync(path.dirname(lock), { recursive: true, mode: 0o700 });
  for (const until = Date.now() + 10_000; !take(lock) && Date.now() < until;) {
    try {
      if (Date.now() - fs.statSync(lock).mtimeMs > 2000) remove(lock);
    } catch {}                                    // given back just now
    moment(15);
  }
  try {
    return change();
  } finally {
    remove(lock);
  }
}
