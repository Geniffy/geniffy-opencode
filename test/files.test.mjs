// The small files an add-on keeps on this computer, when several of its processes want the same one at once: a file that
// is being read is still replaced, and whole; what one changes another never writes over; and a turn left by a process
// that died is given to the next. The same tests in every Geniffy add-on.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { alone, read, remove, take, write } from "../scripts/core/files.mjs";

const FILES = new URL("../scripts/core/files.mjs", import.meta.url).href;
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));

// a process of its own, as a hook is: what it has printed so far, and when it is done
function beside(code, ...args) {
  const child = spawn(process.execPath, ["--input-type=module", "-e",
    `import fs from "node:fs";\nimport { alone, read, write } from "${FILES}";\n${code}`, "--", ...args], { stdio: ["ignore", "pipe", "inherit"] });
  const it = { said: "" };
  child.stdout.on("data", (d) => { it.said += d; });
  it.done = new Promise((ok) => child.on("close", ok));
  return it;
}

test("a file is replaced while others read it, and none of them ever sees it missing or in half", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "geniffy-files-")), file = path.join(dir, "a", "state.json"), stop = path.join(dir, "stop");
  write(file, { i: 0, words: "x" });
  const readers = [1, 2, 3].map(() => beside(`const [file, stop] = process.argv.slice(1);
    while (!fs.existsSync(stop)) {
      fs.writeSync(1, read(file)?.words ? "r" : "-");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }`, file, stop));
  try {
    // on however slow a computer: forty replacements, and until each has read it twenty times meanwhile
    for (let i = 1; i <= 40 || (readers.some((r) => r.said.length < 20) && i < 4000); i += 1) {
      write(file, { i, words: "x".repeat(2000) });
      assert.equal(read(file).i, i);
      await pause(30);
    }
    for (const r of readers) assert.match(r.said, /^r{20,}$/);
    assert.deepEqual(fs.readdirSync(path.join(dir, "a")), ["state.json"], "and nothing is left lying beside it");
    assert.equal(read(path.join(dir, "none.json")), null);
  } finally {
    fs.writeFileSync(stop, "");
    await Promise.all(readers.map((r) => r.done));
    remove(dir);
  }
});

test("changes made at the same moment are all kept, and a turn nobody gave back is taken", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "geniffy-files-")), file = path.join(dir, "n.json"), lock = path.join(dir, "locks", "n");
  try {
    await Promise.all([1, 2, 3, 4].map(() => beside(`const [file, lock] = process.argv.slice(1);
      for (let i = 0; i < 25; i += 1) alone(lock, () => write(file, { n: (read(file)?.n || 0) + 1 }));`, file, lock).done));
    assert.equal(read(file).n, 100);
    assert.ok(take(lock) && !take(lock), "one at a time");
    const began = Date.now();
    alone(lock, () => write(file, { n: 0 }));
    const waited = Date.now() - began;
    assert.ok(waited > 1500 && waited < 9000 && read(file).n === 0, `${waited}`);
    assert.ok(take(lock), "given back afterwards");
  } finally {
    remove(dir);
  }
});
