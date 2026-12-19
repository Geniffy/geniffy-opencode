// OpenCode 1: the add-on loaded as OpenCode 1 loads it (its "./server" export, or the main file of an older one) and
// driven as OpenCode 1 drives it, against a stand-in Geniffy (world.mjs). The memory tools and the commands join the
// settings; a session's system prompt opens with the project's briefing; a prompt gets what bears on it; a failed
// command gets the fix the project proved, and a file gets what was learned about it; a Geniffy command typed as a
// prompt is done here; and a turn is saved when the session goes quiet, with what the person typed and the agent said.
import assert from "node:assert/strict";
import test from "node:test";
import {
  ATTEMPT, DATES, ERROR, fake, openCode1, project, saved, signedIn, signedOut, tidy, until,
} from "./world.mjs";

test.after(tidy);

const BRIEFING = { briefing: "Where things stand (shop):\n- Goal: ship the date fix", now: [], due: [], lessons: [], episodes: [],
                   memories: [] };
const FACT = "- [2026-12-01] CI runs in UTC, so dates move after 18:30 IST";

// a Geniffy with turns: what bears on a prompt about dates, less what the session was told already
fake.s.turn = (args) => {
  const memories = /date/i.test(args.cue) ? [{ id: "memory:5" }].filter((m) => !(args.skip_memories || []).includes(m.id)) : [];
  return { turn: true, briefing: memories.length ? `What is known (facts):\n${FACT}` : "", lessons: [], attempts: [], memories };
};

test("the memory tools and the commands join the settings, and an entry of the person's own is left alone", async () => {
  signedIn();
  const dir = project("shop");
  const oc = await openCode1({ dir });
  assert.equal(oc.config.mcp.geniffy.type, "remote");
  assert.match(oc.config.mcp.geniffy.url, /\/mcp$/);
  assert.deepEqual(Object.keys(oc.config.command).sort(),
                   ["geniffy-login", "geniffy-logout", "geniffy-pause", "geniffy-resume", "geniffy-status"]);
  // the person's own entry for Geniffy, under a name of theirs: nothing is added beside it
  const config = { mcp: { memory: { type: "remote", url: "https://api.geniffy.com/mcp" } }, command: {} };
  await oc.hooks.config(config);
  assert.deepEqual(Object.keys(config.mcp), ["memory"]);
  // an older OpenCode loads the main file, and gets the same add-on
  const older = await openCode1({ dir, main: true });
  assert.equal(older.config.mcp.geniffy.type, "remote");
});

test("a session opens with the briefing, and a prompt gets what bears on it once, unseen on the screen", async () => {
  signedIn();
  fake.s.briefing = BRIEFING;
  const dir = project("shop");
  const oc = await openCode1({ dir });
  const sid = await oc.start();
  const parts = await oc.prompt(sid, "Why do the date tests fail on CI every evening?");
  const added = parts.filter((p) => p.synthetic);
  assert.equal(added.length, 1, "beside what the person typed");
  assert.ok(added[0].text.includes(FACT));
  assert.equal(fake.s.turns.at(-1).cue, "Why do the date tests fail on CI every evening?");
  assert.equal(fake.s.turns.at(-1).tool, "opencode");
  const system = await oc.system(sid);
  assert.ok(system.at(-1).includes("Where things stand (shop)"), "the system prompt opens with the briefing");
  // told once a session; a prompt about something else is told nothing
  const again = await oc.prompt(sid, "And the date tests on CI fail again tonight");
  assert.equal(again.filter((p) => p.synthetic).length, 0);
  assert.deepEqual(fake.s.turns.at(-1).skip_memories, ["memory:5"]);
  const other = await oc.prompt(sid, "Rename the sidebar component to Nav please");
  assert.equal(other.filter((p) => p.synthetic).length, 0);
  fake.s.briefing = null;
});

test("a failed command gets the fix this project proved, without the secret in it; a passing one gets nothing", async () => {
  signedIn();
  fake.s.skills = [DATES];
  fake.s.attempts = [];
  const dir = project("shop");
  const oc = await openCode1({ dir });
  const sid = await oc.start();
  await oc.prompt(sid, "Run the date tests");
  const failed = await oc.answer(sid, [{ tool: "bash", args: { command: "npm test -- dates" }, output: ERROR, metadata: { exit: 1 } }]);
  assert.ok(failed.seen[0].startsWith(ERROR) && failed.seen[0].includes(DATES.card));
  assert.ok(!fake.s.matched.at(-1).error.includes(`sk-${"ant"}-abcdefghijklmnop1234`), "the secret never leaves the computer");
  const asked = fake.s.matched.length;
  const passed = await oc.answer(sid, [{ tool: "bash", args: { command: "npm run lint" }, output: "All good.", metadata: { exit: 0 } }]);
  assert.equal(passed.seen[0], "All good.");
  assert.equal(fake.s.matched.length, asked, "a passing command asks Geniffy nothing");
  fake.s.skills = null;
  fake.s.attempts = null;
});

test("a file an attempt that did not work changed is met with it before the agent changes it", async () => {
  signedIn();
  fake.s.skills = [];
  fake.s.attempts = [ATTEMPT];
  const dir = project("shop");
  const oc = await openCode1({ dir });
  const sid = await oc.start();
  await oc.prompt(sid, "Make the date tests pass");
  await oc.system(sid);   // the session opens: what the project learned is kept on this computer
  const read = await oc.answer(sid, [{ tool: "read", args: { filePath: "src/dates.ts" }, output: "export const today = () => new Date();" }]);
  assert.ok(read.seen[0].includes(ATTEMPT.line));
  fake.s.skills = null;
  fake.s.attempts = null;
});

test("a Geniffy command typed as a prompt is done here, and the model is only told it was", async () => {
  signedIn();
  const dir = project("shop");
  const oc = await openCode1({ dir });
  const sid = await oc.start();
  const parts = await oc.prompt(sid, "geniffy status");
  assert.ok(parts.some((p) => p.synthetic && p.text.startsWith("(The Geniffy plugin handled \"geniffy status\" itself.")));
  assert.ok(oc.said().length >= 1, "the answer is shown to the person");
});

test("geniffy feedback goes to the Geniffy team as typed, and is not saved", async () => {
  signedIn();
  const dir = project("shop");
  const oc = await openCode1({ dir });
  const sid = await oc.start();
  const before = fake.s.feedback.length;
  const parts = await oc.prompt(sid, "geniffy feedback praise: the skills caught a migration I'd have broken");
  assert.ok(parts.some((p) => p.synthetic && p.text.startsWith("(The Geniffy plugin handled \"geniffy feedback\" itself.")));
  assert.deepEqual(fake.s.feedback.slice(before), [{ text: "the skills caught a migration I'd have broken", kind: "praise" }]);
  assert.ok(oc.said().some((s) => /The Geniffy team reads every message/.test(JSON.stringify(s))), "the answer is shown to the person");
  await oc.answer(sid, ["Thanks for sending that."]);
  await oc.idle(sid);
  await until(() => saved(sid).length > 0, 2000);   // whatever of the turn is saved, the feedback is not
  assert.ok(!saved(sid).some((m) => String(m.content).includes("migration I'd have broken")), "nor saved as a memory");
});

test("a turn is saved when the session goes quiet: what the person typed and what the agent said", async () => {
  signedIn();
  const dir = project("shop");
  const oc = await openCode1({ dir });
  const sid = await oc.start();
  await oc.prompt(sid, "Add a test for the currency format");
  await oc.answer(sid, ["Added tests/currency.test.ts, and it passes."]);
  await oc.idle(sid);
  assert.ok(await until(() => saved(sid).length >= 2), "saved in the background");
  const said = saved(sid);
  assert.ok(said.some((m) => m.role === "user" && String(m.content).includes("Add a test for the currency format")));
  assert.ok(said.some((m) => m.role === "assistant" && String(m.content).includes("Added tests/currency.test.ts")));
});

test("signed out, a session is told how to sign in and nothing is saved", async () => {
  signedOut();
  const dir = project("shop");
  const oc = await openCode1({ dir });
  const sid = await oc.start();
  await oc.prompt(sid, "Add a test for the date format please");
  const system = await oc.system(sid);
  assert.match(system.at(-1), /not signed in/);
  await oc.answer(sid, ["Done."]);
  await oc.idle(sid);
  assert.equal(saved(sid).length, 0);
});
