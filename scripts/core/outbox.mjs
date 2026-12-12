// A save is handed over to a process of its own (save.mjs), so a hook never waits for it, and closing the coding tool a
// moment later does not cut it off. A tool that runs the add-on inside itself, in a program that is not Node (INSIDE:
// OpenCode), has it done there, one save after another, and waits for the last of them as it closes (settled). Either
// way it waits as a job on this computer until it is done. One that could not be sent stays a job: the next save of its
// session sends what it meant to, or the next session that starts here does.
// The same file in every Geniffy add-on.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { INSIDE, jobFile, jobSince, jobs, readJson, removeFile, writeJson } from "./lib.mjs";
import { save } from "./save.mjs";

const SAVE = fileURLToPath(new URL("./save.mjs", import.meta.url));

let line = Promise.resolve();   // the saves done in here, one after another

// What is being saved in here has been sent, or so many milliseconds went by.
export function settled(ms = 10_000) {
  let timer;
  return Promise.race([line, new Promise((ok) => { timer = setTimeout(ok, ms); })]).finally(() => clearTimeout(timer));
}

function start(...args) {
  if (INSIDE) {
    for (const name of args) line = line.then(() => save(name)).catch(() => {});
    return true;
  }
  const child = spawn(process.execPath, [SAVE, ...args], { detached: true, stdio: "ignore", windowsHide: true });
  child.on("error", () => {});
  if (child.pid) child.unref();
  return Boolean(child.pid);
}

// job: { session, transcript, dir, cwd, event, last, prompts, wait } as save.mjs takes it. Resolves to its name.
export async function handOver(job) {
  const name = jobFile(job.session);
  writeJson(name, job);
  if (!start(name)) await save(name);   // this computer would not start it: saved here instead
  return name;
}

// whether a job handed over is still being done
export function underWay(name) {
  const job = readJson(name);
  return Boolean(job) && !job.failed;
}

// The saves left behind: one that failed, and one whose process went with the computer. After a week they are let go.
const LEFT_AFTER_MS = 10 * 60_000, KEPT_MS = 7 * 24 * 3600_000;

export function sendWaiting() {
  const left = jobs().filter((name) => {
    const age = Date.now() - jobSince(name);
    if (age > KEPT_MS) removeFile(name);
    return age <= KEPT_MS && (age > LEFT_AFTER_MS || readJson(name)?.failed);
  });
  if (left.length) start(...left.slice(0, 20));
}
