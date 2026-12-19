// 0.7: the person sees the same lines as in every agent (core/labels.mjs), in OpenCode 1 as a toast and in OpenCode 2 as a
// line in the session once the turn is over: what a session opened with, and once what the last session here saved, with
// its page; what a prompt recalled and what the session's saves taught since; and that Geniffy could not be reached, once
// a session, never as an empty memory.
import assert from "node:assert/strict";
import test from "node:test";
import { NOTHING, UNREACHABLE } from "../scripts/core/labels.mjs";
import { fake, openCode1, openCode2, project, signedIn, tidy, until } from "./world.mjs";

test.after(tidy);

const PAGE = "https://geniffy.com/app/sessions/";
const BRIEFING = { briefing: "Where things stand (labels):\n- Goal: one label set", now: [{ id: 1 }], due: [], lessons: [], episodes: [],
                   memories: [{ id: "memory:1" }] };
let kept = 0;
const turns = (args) => ({ turn: true, briefing: /schema/.test(args.cue) ? "What is known (facts):\n- The fixture is sample.db" : "",
                           lessons: [], attempts: [], memories: /schema/.test(args.cue) ? [{ id: "memory:5" }] : [],
                           ...(kept ? { saved: { memories: kept, url: `${PAGE}1` } } : {}) });

test("OpenCode 1: a session opens on what it recalled, once on what the last one saved, and a prompt says what it recalled and saved", async () => {
  signedIn();
  fake.s.down = false;
  fake.s.briefing = { ...BRIEFING, last_session: { memories: 2, url: `${PAGE}70` } };
  fake.s.turn = turns;
  kept = 0;
  const oc = await openCode1({ dir: project("labels") });
  const sid = await oc.start();
  await oc.prompt(sid, "Rename the sidebar component to Nav");
  await oc.system(sid);
  assert.ok(await until(() => oc.labels().length === 2), oc.labels().join(" | "));
  assert.deepEqual(oc.labels(), ["Geniffy: recalled where things stand and 1 memory",
                                 `Geniffy: your last session here saved 2 memories. Review them: ${PAGE}70`]);
  kept = 2;
  await oc.prompt(sid, "The schema version went up again, why");
  assert.deepEqual(oc.labels().slice(2), ["Geniffy: recalled 1 memory\nGeniffy: saved 2 memories"]);
  assert.equal(oc.labels().length, 3);
  await oc.prompt(sid, "Rename the footer component to Bottom");
  assert.equal(oc.labels().length, 3, "nothing new, nothing said");

  const again = await oc.start();
  await oc.system(again);
  assert.ok(await until(() => oc.labels().length === 4));
  assert.equal(oc.labels().at(-1), "Geniffy: recalled where things stand and 1 memory", "the last session's line is said once");
});

test("OpenCode 1: a project the memory holds nothing about yet says so; a Geniffy that does not answer is said once", async () => {
  signedIn();
  fake.s.briefing = { briefing: "", now: [], due: [], lessons: [], episodes: [], memories: [] };
  fake.s.turn = turns;
  kept = 0;
  const oc = await openCode1({ dir: project("empty") });
  const sid = await oc.start();
  await oc.system(sid);
  assert.ok(await until(() => oc.labels().length === 1));
  assert.deepEqual(oc.labels(), [NOTHING]);

  fake.s.down = true;
  try {
    const down = await openCode1({ dir: project("down") });
    const d = await down.start();
    const system = await down.system(d);
    assert.match(system.at(-1), /did not answer just now/);
    assert.ok(await until(() => down.labels().length === 1));
    assert.deepEqual(down.toasts.filter((t) => t.message.startsWith("Geniffy: ")).map((t) => [t.message, t.variant]), [[UNREACHABLE, "warning"]]);
    await down.prompt(d, "Why do the upload tests fail at sixty seconds");
    assert.equal(down.labels().length, 1, "said once a session");
  } finally {
    fake.s.down = false;
  }
});

test("OpenCode 2: the same lines, said in the session once the turn is over", async () => {
  signedIn();
  fake.s.briefing = { ...BRIEFING, last_session: { memories: 1, url: `${PAGE}71` } };
  fake.s.turn = turns;
  kept = 3;
  const two = await (await openCode2({ dir: project("labels2") })).load();
  const sid = await two.start();
  await two.prompt(sid, "The schema version went up again, why");
  await two.step(sid, ["It is the fixture."]);
  assert.equal(two.lines.length, 0, "nothing is said while the turn runs");
  two.end(sid);
  await two.quiet();
  assert.ok(await until(() => two.lines.length >= 1));
  const said = two.lines.map((l) => l.text.replace(/^\(The Geniffy plugin showed the person this: ([\s\S]*)\)$/, "$1")).join("\n").split("\n");
  assert.deepEqual(said, ["Geniffy: recalled where things stand and 1 memory", `Geniffy: your last session here saved 1 memory. Review them: ${PAGE}71`,
                          "Geniffy: recalled 1 memory", "Geniffy: saved 3 memories"], "what the session opened with first");
  assert.ok(two.lines.every((l) => l.metadata?.source && l.resume === false), "a line for the person: the model never gets it");
  await two.close();
});
