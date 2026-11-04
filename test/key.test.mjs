// A server or CI has no browser: GENIFFY_API_KEY works instead of a sign-in, is used first, and never lands on disk.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startFake } from "./fake-geniffy.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const KEY = "gnf_live_" + "k".repeat(43);
const LIB = pathToFileURL(path.join(ROOT, "scripts/core/lib.mjs")).href;

// Runs a process of its own and waits without blocking: the stand-in Geniffy answers from this one.
function node(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("close", (code) => {
      assert.equal(code, 0, err);
      resolve(out.trim());
    });
  });
}

// A short script, run the way a hook runs: a process of its own, with its own environment.
const script = (body, env) => node(["--input-type=module", "-e", `const lib = await import(${JSON.stringify(LIB)}); ${body}`], env);

async function world() {
  const fake = await startFake();
  fake.s.key = KEY;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "geniffy-key-"));
  return { fake, home, env: { ...process.env, GENIFFY_API_URL: fake.base, GENIFFY_PLUGIN_HOME: home, GENIFFY_API_KEY: KEY } };
}

test("a key stands in for a sign-in, and nothing is written to disk", async () => {
  const { fake, home, env } = await world();
  assert.equal(await script("console.log(lib.canSave())", env), "true");
  assert.equal(await script("console.log(await lib.accessToken())", env), KEY);
  assert.deepEqual(fs.readdirSync(home), []);
  await fake.close();
});

test("a key reaches the memory tools, with no refresh or sign-in behind it", async () => {
  const { fake, env } = await world();
  await script('console.log(JSON.stringify(await lib.tool("remember", { text: "Kept on a server" })))', env);
  assert.equal(fake.s.remembered.length, 1);
  assert.equal(fake.s.refreshCalls, 0);
  await fake.close();
});

test("a pause still holds with a key", async () => {
  const { fake, env } = await world();
  await script("lib.setState({ paused: true })", env);
  assert.equal(await script("console.log(lib.canSave())", env), "false");
  await fake.close();
});

test("no key and no sign-in is still signed out", async () => {
  const { fake, env } = await world();
  assert.equal(await script("console.log(JSON.stringify(lib.credentials()), lib.canSave())", { ...env, GENIFFY_API_KEY: "" }), "null false");
  await fake.close();
});

const COMMANDS = pathToFileURL(path.join(ROOT, "scripts/core/commands.mjs")).href;
const say = (name, env) => script(`const c = await import(${JSON.stringify(COMMANDS)}); console.log(await c.run(${JSON.stringify(name)}))`, env);

test("status names the key, a refused key says so, and logout has nothing to end", async () => {
  const { fake, env } = await world();
  assert.match(await say("status", env), /Using GENIFFY_API_KEY, reading and saving\./);
  assert.match(await say("logout", env), /no sign-in to end here/);
  assert.equal(fake.s.revoked.length, 0);
  fake.s.access.clear();
  fake.s.key = "another";
  assert.match(await say("status", env), /GENIFFY_API_KEY was refused/);
  await fake.close();
});
