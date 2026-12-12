// OpenCode 2: the add-on loaded as OpenCode 2 loads it ({ id, setup } from its "./server" export, set up once for each
// folder) and driven as OpenCode 2 drives it, by events in order and by its hooks, against a stand-in Geniffy (world.mjs).
// The memory tools and the commands are added; each call to the model opens with the project's briefing, and what bears
// on a prompt goes with that prompt to every later call; a failed shell command gets the fix the project proved; the
// commands answer in the session; and a turn is saved when it ends.
import assert from "node:assert/strict";
import test from "node:test";
import { DATES, ERROR, fake, openCode2, project, saved, signedIn, tidy, until } from "./world.mjs";

test.after(tidy);

const BRIEFING = { briefing: "Where things stand (shop):\n- Goal: ship the date fix", now: [], due: [], lessons: [], episodes: [],
                   memories: [] };
const FACT = "- [2026-12-01] CI runs in UTC, so dates move after 18:30 IST";
fake.s.turn = (args) => {
  const memories = /date/i.test(args.cue) ? [{ id: "memory:5" }].filter((m) => !(args.skip_memories || []).includes(m.id)) : [];
  return { turn: true, briefing: memories.length ? `What is known (facts):\n${FACT}` : "", lessons: [], attempts: [], memories };
};
const textOf = (message) => message.content.map((c) => c.text).join("\n");

test("the memory tools and the commands are added, and an entry of the person's own is left alone", async () => {
  signedIn();
  const dir = project("shop");
  const oc = await (await openCode2({ dir })).load();
  assert.equal(oc.servers.get("geniffy").type, "remote");
  assert.equal(oc.servers.get("geniffy").codemode, false);
  assert.deepEqual([...oc.commands.keys()].sort(),
                   ["geniffy-login", "geniffy-logout", "geniffy-pause", "geniffy-resume", "geniffy-status"]);
  await oc.close();
  const own = await (await openCode2({ dir })).load({ memory: { type: "remote", url: "https://api.geniffy.com/mcp" } });
  assert.deepEqual([...own.servers.keys()], ["memory"]);
  await own.close();
});

test("each call opens with the briefing, and what bears on a prompt goes with it to every later call", async () => {
  signedIn();
  fake.s.briefing = BRIEFING;
  const dir = project("shop");
  const oc = await (await openCode2({ dir })).load();
  const sid = await oc.start();
  await oc.quiet();
  await oc.prompt(sid, "Why do the date tests fail on CI every evening?");
  const first = await oc.step(sid, ["Looking at the clock."]);
  assert.ok(first.request.system.some((s) => s.text.includes("Where things stand (shop)")));
  assert.ok(textOf(first.request.messages[0]).includes(FACT), "beside what the person typed");
  assert.equal(fake.s.turns.at(-1).tool, "opencode");
  const later = await oc.step(sid, ["Found it."]);
  assert.ok(textOf(later.request.messages[0]).includes(FACT), "and in every later call of the session");
  oc.end(sid);
  await oc.quiet();
  // told once a session
  await oc.prompt(sid, "The date tests on CI fail again tonight");
  const next = await oc.step(sid, ["Again."]);
  assert.ok(!textOf(next.request.messages.at(-1)).includes(FACT));
  assert.deepEqual(fake.s.turns.at(-1).skip_memories, ["memory:5"]);
  oc.end(sid);
  await oc.quiet();
  await oc.close();
  fake.s.briefing = null;
});

test("a failed shell command gets the fix this project proved; a passing one gets nothing", async () => {
  signedIn();
  fake.s.skills = [DATES];
  fake.s.attempts = [];
  const dir = project("shop");
  const oc = await (await openCode2({ dir })).load();
  const sid = await oc.start();
  await oc.prompt(sid, "Run the date tests");
  const failed = await oc.step(sid, [{ tool: "shell", input: { command: "npm test -- dates" },
                                       content: [{ type: "text", text: ERROR }], metadata: { exit: 1 } }]);
  const seen = failed.seen[0].map((c) => c.text).join("\n");
  assert.ok(seen.startsWith(ERROR) && seen.includes(DATES.card));
  assert.ok(!fake.s.matched.at(-1).error.includes(`sk-${"ant"}-abcdefghijklmnop1234`), "the secret never leaves the computer");
  const asked = fake.s.matched.length;
  const passed = await oc.step(sid, [{ tool: "shell", input: { command: "npm run lint" }, content: [{ type: "text", text: "All good." }],
                                       metadata: { exit: 0 } }]);
  assert.deepEqual(passed.seen[0], [{ type: "text", text: "All good." }]);
  assert.equal(fake.s.matched.length, asked);
  oc.end(sid);
  await oc.quiet();
  await oc.close();
  fake.s.skills = null;
  fake.s.attempts = null;
});

test("a Geniffy command from the list answers in the session, for the person and not the model", async () => {
  signedIn();
  const dir = project("shop");
  const oc = await (await openCode2({ dir })).load();
  const sid = await oc.start();
  await oc.run(sid, "geniffy-status");
  assert.ok(await until(() => oc.lines.length > 0));
  assert.match(oc.lines.at(-1).text, /^\(The Geniffy plugin showed the person this: /);
  assert.equal(oc.lines.at(-1).metadata.source, "geniffy");
  // what it put in the session never reaches the model
  await oc.prompt(sid, "Thanks, carry on with the tests");
  const step = await oc.step(sid, ["On it."]);
  assert.ok(step.request.messages.every((m) => !textOf(m).includes("The Geniffy plugin showed the person")));
  oc.end(sid);
  await oc.quiet();
  await oc.close();
});

test("a turn is saved when it ends: what the person typed and what the agent said", async () => {
  signedIn();
  const dir = project("shop");
  const oc = await (await openCode2({ dir })).load();
  const sid = await oc.start();
  await oc.prompt(sid, "Add a test for the currency format");
  await oc.step(sid, ["Added tests/currency.test.ts, and it passes."]);
  oc.end(sid);
  await oc.quiet();
  assert.ok(await until(() => saved(sid).length >= 2), "saved in the background");
  const said = saved(sid);
  assert.ok(said.some((m) => m.role === "user" && String(m.content).includes("Add a test for the currency format")));
  assert.ok(said.some((m) => m.role === "assistant" && String(m.content).includes("Added tests/currency.test.ts")));
  await oc.close();
});
