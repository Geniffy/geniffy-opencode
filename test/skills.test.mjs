// Skills in OpenCode: the plugin loaded the way OpenCode loads it, its tool hooks driven as OpenCode drives them for a
// shell command, against a stand-in Geniffy. A failed command's result gains the fix this project learned for that
// error (secrets removed before the error leaves the computer), a failure piped through tail too, nothing changes
// when there is nothing to hand over, the command passing after a fix is counted as helped, and each session's first
// system prompt comes after a check of every skill against the code on disk.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { startFake } from "./fake-geniffy.mjs";

// The settings are read when the plugin is imported, so the stand-in and a sign-in come first.
const fake = await startFake();
const home = fs.mkdtempSync(path.join(os.tmpdir(), "geniffy-opencode-k-"));
Object.assign(process.env, { GENIFFY_API_URL: fake.base, GENIFFY_PLUGIN_HOME: home, GENIFFY_NO_BROWSER: "1" });
const access = "gnf_at_test";
fake.s.access.set(access, { exp: Date.now() + 3600_000, family: "f" });
fs.writeFileSync(path.join(home, "credentials.json"), JSON.stringify({
  access_token: access, refresh_token: "gnf_rt_test", client_id: "c", expires_at: Date.now() + 3600_000,
  scope: "memory:read memory:write" }));
const mod = await import("../index.mjs");
test.after(async () => {
  await fake.close();
  fs.rmSync(home, { recursive: true, force: true });
});

const CARD = "Skill: Date tests that fail only on CI in the evening: use the project's clock helper\n" +
  "Use it when: date tests pass on a laptop but fail on CI after 18:30 IST\nSteps:\n" +
  "1. Replace new Date() with clock.today() in src/dates.ts\n2. Run TZ=UTC npm test -- dates\n" +
  "How to check: the date tests pass with TZ=UTC";
const DATES = { id: 9, only: "dates.test", card: CARD, review: "live",
                mentions: { files: ["src/dates.ts"], commands: ["TZ=UTC npm test -- dates"], symbols: ["clock.today()"] } };
const ERROR = "FAIL src/dates.test.ts\n  expected 2026-11-30 received 2026-12-01\n" +
              "  at Object.<anonymous> (src/dates.test.ts:12:5)\nkey sk-" + "ant-abcdefghijklmnop1234 in env";

function makeClient() {
  const c = { toasts: [], tui: { showToast: async ({ body }) => { c.toasts.push(body.message); return true; } },
              session: { messages: async () => ({ data: [] }) } };
  return c;
}

let calls = 0;
// A shell command run through the plugin's hooks, as OpenCode runs it: before (with its arguments), then after (with
// what it printed and how it ended). Returns what the agent sees of the result.
async function shell(hooks, { command, output, exit, session = "s1" }) {
  const callID = `call_${++calls}`;
  await hooks["tool.execute.before"]({ tool: "bash", sessionID: session, callID }, { args: { command } });
  const result = { title: command, output, metadata: { output, exit, description: "run" } };
  await hooks["tool.execute.after"]({ tool: "bash", sessionID: session, callID }, result);
  return result;
}

const shop = path.join(os.tmpdir(), "shop");

test("a failed command's result gains the fix this project learned for that error", async () => {
  fake.s.skills = [DATES];
  fake.s.matched.length = 0;
  const client = makeClient();
  const hooks = await mod.GeniffyPlugin({ client, directory: shop, worktree: shop });
  const r = await shell(hooks, { command: "npm test -- dates", output: ERROR, exit: 1 });
  assert.match(r.output, /^FAIL src\/dates\.test\.ts/, "the command's own output comes first");
  assert.match(r.output, /Geniffy: this project has a proven fix for an error like this one/);
  assert.match(r.output, /clock\.today\(\)/);
  assert.equal(fake.s.matched.at(-1).project, "shop");
  assert.match(fake.s.matched.at(-1).error, /\$ npm test -- dates$/);
  assert.ok(!fake.s.matched.at(-1).error.includes(`sk-${"ant"}-abcdefghijklmnop1234`), "the secret never leaves the computer");
  assert.deepEqual(client.toasts, ["Geniffy found a proven fix for this error."]);
});

test("a failure piped through tail, which ends at exit code 0, still gets the fix", async () => {
  fake.s.skills = [DATES];
  const hooks = await mod.GeniffyPlugin({ client: makeClient(), directory: shop, worktree: shop });
  const r = await shell(hooks, { command: "npm test -- dates 2>&1 | tail", output: `${ERROR}\nTests: 1 failed`, exit: 0, session: "s2" });
  assert.match(r.output, /proven fix/);
});

test("nothing changes for passing output, an unrelated error or an older Geniffy", async () => {
  fake.s.skills = [DATES];
  const hooks = await mod.GeniffyPlugin({ client: makeClient(), directory: shop, worktree: shop });
  const before = fake.s.matched.length;
  const ok = await shell(hooks, { command: "npm test", output: "Tests: 5 passed, 5 total", exit: 0, session: "s3" });
  assert.equal(ok.output, "Tests: 5 passed, 5 total");
  assert.equal(fake.s.matched.length, before, "a passing command asks Geniffy nothing");
  const other = await shell(hooks, { command: "docker ps", output: "Error: permission denied on the socket", exit: 1, session: "s3" });
  assert.equal(other.output, "Error: permission denied on the socket");
  fake.s.skills = null;
  const older = await shell(hooks, { command: "npm test -- dates", output: ERROR, exit: 1, session: "s4" });
  assert.equal(older.output, ERROR);
});

test("the command passing after a fix was handed out is counted as helped", async () => {
  fake.s.skills = [DATES];
  fake.s.outcomes.length = 0;
  const hooks = await mod.GeniffyPlugin({ client: makeClient(), directory: shop, worktree: shop });
  await shell(hooks, { command: "npm test -- dates", output: ERROR, exit: 1, session: "s5" });
  await shell(hooks, { command: "TZ=UTC npm test -- dates", output: "Tests: 5 passed", exit: 0, session: "s5" });
  assert.deepEqual(fake.s.outcomes, [{ id: 9, helped: true }]);
});

test("a session's first system prompt comes after each skill is checked against the code on disk", async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "shop-"));
  execFileSync("git", ["init", "-q"], { cwd: repo });
  fs.writeFileSync(path.join(repo, "README.md"), "shop\n");
  fake.s.skills = [DATES];
  fake.s.checked.length = 0;
  try {
    const hooks = await mod.GeniffyPlugin({ client: makeClient(), directory: repo, worktree: repo });
    const output = { system: [] };
    await hooks["experimental.chat.system.transform"]({ sessionID: "s6" }, output);
    assert.equal(fake.s.checked.length, 1);
    assert.equal(fake.s.checked[0].ok, false);
    assert.ok(output.system.length >= 1);
  } finally { fs.rmSync(repo, { recursive: true, force: true }); }
});
