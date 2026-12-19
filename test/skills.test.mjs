// Skills in OpenCode 1 and 2, against a stand-in Geniffy (world.mjs): a failed command's result gains the fix this project
// learned for that error, with the project and the command it ran; a failure piped through tail too; nothing changes for
// passing output, an unrelated error or an older Geniffy; the command passing after a fix was handed out is counted as
// helped; and a session's first call to the model comes after each skill is checked against the code on disk.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { DATES, ERROR, fake, openCode1, openCode2, project, signedIn, tidy } from "./world.mjs";

test.after(tidy);
signedIn();

const bash = (command, output, exit) => ({ tool: "bash", args: { command }, output, metadata: { exit } });
const shell = (command, output, exit) => ({ tool: "shell", input: { command }, content: [{ type: "text", text: output }], metadata: { exit } });
const words = (seen) => (Array.isArray(seen) ? seen.map((c) => c.text).join("\n") : seen);

test("a failed command's result gains the fix this project learned for that error, with the project and the command", async () => {
  fake.s.skills = [DATES];
  const dir = project("shop");
  const oc = await openCode1({ dir });
  const sid = await oc.start();
  const { seen } = await oc.answer(sid, [bash("npm test -- dates", ERROR, 1)]);
  assert.match(seen[0], /^FAIL src\/dates\.test\.ts/, "the command's own output comes first");
  assert.match(seen[0], /Geniffy: this project has a proven fix for an error like this one/);
  assert.equal(fake.s.matched.at(-1).project, "shop");
  assert.match(fake.s.matched.at(-1).error, /\$ npm test -- dates$/);
  assert.ok(oc.said().includes("Geniffy: found a proven fix for this error."));
});

test("a failure piped through tail, which ends at exit code 0, still gets the fix, in both versions", async () => {
  fake.s.skills = [DATES];
  const dir = project("shop");
  const one = await openCode1({ dir });
  const s1 = await one.start();
  const piped = await one.answer(s1, [bash("npm test -- dates 2>&1 | tail", `${ERROR}\nTests: 1 failed`, 0)]);
  assert.match(piped.seen[0], /proven fix/);
  const two = await (await openCode2({ dir })).load();
  const s2 = await two.start();
  await two.prompt(s2, "Run the date tests");
  const step = await two.step(s2, [shell("npm test -- dates 2>&1 | tail", `${ERROR}\nTests: 1 failed`, 0)]);
  assert.match(words(step.seen[0]), /proven fix/);
  two.end(s2);
  await two.quiet();
  await two.close();
});

test("nothing changes for passing output, an unrelated error or an older Geniffy", async () => {
  fake.s.skills = [DATES];
  const dir = project("shop");
  const oc = await openCode1({ dir });
  const sid = await oc.start();
  const before = fake.s.matched.length;
  const ok = await oc.answer(sid, [bash("npm test", "Tests: 5 passed, 5 total", 0)]);
  assert.equal(ok.seen[0], "Tests: 5 passed, 5 total");
  assert.equal(fake.s.matched.length, before, "a passing command asks Geniffy nothing");
  const other = await oc.answer(sid, [bash("docker ps", "Error: permission denied on the socket", 1)]);
  assert.equal(other.seen[0], "Error: permission denied on the socket");
  fake.s.skills = null;
  const older = await oc.answer(await oc.start(), [bash("npm test -- dates", ERROR, 1)]);
  assert.equal(older.seen[0], ERROR);
});

test("the command passing after a fix was handed out is counted as helped", async () => {
  fake.s.skills = [DATES];
  fake.s.outcomes.length = 0;
  const dir = project("shop");
  const oc = await openCode1({ dir });
  const sid = await oc.start();
  await oc.answer(sid, [bash("npm test -- dates", ERROR, 1)]);
  await oc.answer(sid, [bash("TZ=UTC npm test -- dates", "Tests: 5 passed", 0)]);
  assert.deepEqual(fake.s.outcomes, [{ id: 9, helped: true }]);
});

test("a session's first call to the model comes after each skill is checked against the code on disk", async () => {
  fake.s.skills = [DATES];
  fake.s.checked.length = 0;
  const dir = project("shop");
  fs.rmSync(path.join(dir, "src", "dates.ts"));   // the file the skill names is gone
  const oc = await openCode1({ dir });
  const sid = await oc.start();
  const system = await oc.system(sid);
  assert.equal(fake.s.checked.length, 1);
  assert.equal(fake.s.checked[0].ok, false);
  assert.ok(system.length >= 2);
  fake.s.skills = null;
});
