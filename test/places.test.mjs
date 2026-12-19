// 0.6: where sessions are saved when the person is in a team. One sign-in for each place (Personal, a team), chosen on
// Geniffy's approval screen; each repository saves into one place, chosen there, or worked out the first time it is
// used and kept; a team's sign-in that ends is said once and saves nothing more; and a save goes where its session went.
// OpenCode runs the add-on inside itself for every folder it works in at once, so each folder keeps to its own place.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { ROOT, fake, home, openCode1, openCode2, project, saved, signedIn, tidy, until } from "./world.mjs";

// Only once world.mjs has pointed the add-on at the stand-in Geniffy and a folder of the test's own: the add-on reads where
// they are as it is first imported.
const { settled } = await import("../scripts/core/outbox.mjs");
assert.equal(process.env.GENIFFY_PLUGIN_HOME, home);

test.after(tidy);

const PERSONAL = { id: null, name: "Personal" };
const ACME = { id: "t_acme00000000000001", name: "Acme" };
const GLOBEX = { id: "t_globex000000000001", name: "Globex" };
const AGAIN = 'sign in from this folder: type "geniffy login" in OpenCode.';

// Each test starts on a computer signed in nowhere, against a Geniffy that has forgotten the one before.
test.beforeEach(async () => {
  await settled(8000);
  for (const name of fs.readdirSync(home)) fs.rmSync(path.join(home, name), { recursive: true, force: true });
  Object.assign(fake.s, { place: null, refuseAfter: null });
  for (const kept of [fake.s.left, fake.s.placeOf]) kept.clear();
  for (const kept of [fake.s.into, fake.s.remembered, fake.s.revoked]) kept.length = 0;
});

// Signs in from a folder, choosing `place` on the approval screen, as "node scripts/login.mjs <folder>" does by hand.
// page: what the browser shows once it is done.
function login(dir, place) {
  fake.s.place = place;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, "scripts", "login.mjs"), dir], { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", opened = null;
    child.stdout.on("data", (d) => {
      out += d;
      const m = out.match(/https?:\/\/\S+\/oauth\/authorize\S+/);
      if (m && !opened) opened = fetch(m[0]).then((r) => r.text()).catch(() => "");
    });
    child.on("close", async (code) => resolve({ code, out, page: (await opened)?.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() }));
  });
}

// A repository named so, whose origin is `origin`; without one, a folder outside git.
function repo(name, origin) {
  const dir = project(name, { git: Boolean(origin) });
  if (origin) execFileSync("git", ["remote", "add", "origin", origin], { cwd: dir, stdio: "ignore" });
  return dir;
}
const folders = () => ({
  notes: repo("notes", "git@github.com:mira/notes.git"),
  shipments: repo("shipments", "https://x-access-token:s3cr3t@github.com/acme/shipments.git"),
  billing: repo("billing", "https://github.com/acme/billing.git"),
  api: repo("api", "ssh://git@github.com:22/Acme/api.git"),
  loose: repo("loose"),
});

// where each call of a tool went: [project, place]
const went = (name) => fake.s.into.filter((c) => c.name === name).map((c) => [c.project, c.place]);

// OpenCode 1: a session opened, its first call to the model made (when its briefing is asked for), and what was shown
async function opened(oc) {
  const sid = await oc.start();
  await oc.system(sid);
  return sid;
}
// a turn: a prompt, the agent's answer, and the session going quiet, when it is saved
async function turn(oc, sid, words) {
  await oc.prompt(sid, words);
  await oc.answer(sid, ["Noted, and done."]);
  await oc.idle(sid);
}

test("each repository saves where it was chosen, its owner's others follow, and a new one is told where it saves", async () => {
  const f = folders();

  // Signed in to Personal from a side project: nothing about places, there is only the one.
  const own = await login(f.notes, PERSONAL);
  assert.equal(own.code, 0, own.out);
  assert.doesNotMatch(own.out, /This folder saves into/);
  assert.match(own.page, /Connected Your Geniffy memory is connected to OpenCode\. You can close this tab\./);
  const billing = await openCode1({ dir: f.billing });
  await opened(billing);
  assert.deepEqual(billing.told(), [], "one place: nothing new is said");
  assert.deepEqual(billing.labels(), ["Geniffy: recalled 2 memories"], "what the session opened with, as in every agent");

  // Signed in to Acme from a work repository: it saves there, and so does the other one of github.com/acme.
  const team = await login(f.shipments, ACME);
  assert.equal(team.code, 0, team.out);
  assert.match(team.out, /This folder saves into Acme\. So do your other github\.com\/acme repositories on this computer: billing\.\nSigned in on this computer to Personal and Acme\./);
  assert.match(team.page, /OpenCode is connected to Acme's Geniffy memory: chats in shipments save there\. So do your other github\.com\/acme repositories on this computer: billing\. You can close this tab\./);

  // A session's briefing comes from where its folder saves now; nothing is shown, as that was chosen.
  const b = await opened(billing);
  assert.match((await billing.system(b)).at(-1), /^You have the Geniffy memory of Acme, a team this user is in/);
  assert.deepEqual(went("profile").at(-1), [undefined, ACME.id], "the briefing came from Acme");
  assert.deepEqual(billing.told(), []);

  // A repository of the same owner, never used: Acme, shown once. One outside git: Personal, shown once too.
  const api = await openCode1({ dir: f.api });
  await opened(api);
  assert.deepEqual(api.toasts.filter((t) => !t.message.startsWith("Geniffy: ")).map((t) => [t.message, t.variant]),
                   [[`Geniffy saves this folder into Acme, like your other github.com/acme repositories. To choose another place, ${AGAIN}`, "info"]]);
  await opened(api);
  assert.equal(api.told().length, 1, "once");
  const loose = await openCode1({ dir: f.loose });
  await opened(loose);
  assert.deepEqual(loose.told(), ["Geniffy saves this folder into Personal. To save it into Acme instead, choose it when you sign in " +
    'from this folder: type "geniffy login" in OpenCode.']);

  // Two folders at work in the same OpenCode at once: each turn is saved where its own folder saves.
  const shipments = await openCode1({ dir: f.shipments }), notes = await openCode1({ dir: f.notes });
  const s = await shipments.start(), n = await notes.start();
  await Promise.all([turn(shipments, s, "We ship on Tuesdays from the Acme repo."), turn(notes, n, "My notes app syncs every night at two."),
                     turn(billing, b, "Invoices go out on the first of the month.")]);
  assert.ok(await until(() => saved(s).length && saved(n).length && saved(b).length), "saved in the background");
  assert.deepEqual(went("remember").sort(), [["billing", ACME.id], ["notes", null], ["shipments", ACME.id]]);
  assert.match((await notes.system(n)).at(-1), /^You have this user's Geniffy memory/);

  // Status says where this folder saves, and why there: typed in OpenCode 1, and as /geniffy-status in OpenCode 2.
  await shipments.prompt(s, "geniffy status");
  assert.match(shipments.told().at(-1), /reading and saving\.\nThis folder saves into Acme: you chose it here\. To choose another place, sign in from this folder: type "geniffy login" in OpenCode\.\nSigned in on this computer to Personal and Acme\.\nSaving: on/);
  const two = await (await openCode2({ dir: f.api })).load();
  await two.run(await two.start(), "geniffy-status");
  assert.ok(await until(() => two.lines.length));
  assert.match(two.lines.at(-1).text, /\nThis folder saves into Acme\. To choose another place, sign in from this folder/);
  await two.close();

  // Signing in to Acme again keeps one sign-in for it: the one before is ended at Geniffy.
  const was = JSON.parse(fs.readFileSync(path.join(home, "places", `${ACME.id}.json`), "utf8"));
  assert.equal((await login(f.shipments, ACME)).code, 0);
  assert.deepEqual(fake.s.revoked.at(-1), { token: was.refresh_token, token_type_hint: "refresh_token", client_id: was.client_id });
  assert.deepEqual(fs.readdirSync(path.join(home, "places")), [`${ACME.id}.json`]);

  // Choosing Personal in a work repository moves only that one: the others keep Acme, which was chosen.
  const moved = await login(f.billing, PERSONAL);
  assert.match(moved.out, /This folder saves into Personal\.\n/);
  assert.doesNotMatch(moved.out, /So do your other/);
  const b2 = await billing.start(), s2 = await shipments.start();
  await Promise.all([turn(billing, b2, "Billing is my own experiment now."), turn(shipments, s2, "Shipments still go out on Tuesdays.")]);
  assert.ok(await until(() => saved(b2).length && saved(s2).length));
  assert.deepEqual(went("remember").slice(-2).sort(), [["billing", null], ["shipments", ACME.id]]);

  // Signing out ends every sign-in and forgets where each repository saves.
  await notes.prompt(n, "geniffy logout");
  assert.match(notes.told().at(-1), /^Signed out of Geniffy on this computer, from Personal and Acme, and nothing more is saved from here\./);
  assert.equal(fake.s.revoked.length, 4, "the two replaced along the way, and the two kept");
  for (const left of ["credentials.json", "places", "projects.json"]) assert.ok(!fs.existsSync(path.join(home, left)), left);
});

test("a team's sign-in that ends is said once where it happens, and its folder saves nothing until a place is chosen", async () => {
  const f = folders();
  await login(f.notes, PERSONAL);
  await login(f.shipments, ACME);
  fake.s.left.add(ACME.id);                                  // she left Acme: its sign-ins are refused, with why

  // OpenCode 2: the prompt's own read is refused, and the session says so once. The turn is saved nowhere.
  const oc = await (await openCode2({ dir: f.shipments })).load();
  const id = await oc.start();
  await oc.prompt(id, "Is the release still on Tuesday this week?");
  await oc.step(id, ["It is, on Tuesday."]);
  oc.end(id);
  await oc.quiet();
  assert.deepEqual(oc.lines.map((l) => l.description),
                   ['You\'re no longer in Acme. Sign in again to choose where your agent saves: type "geniffy login" in OpenCode.']);
  assert.ok(!fs.existsSync(path.join(home, "places", `${ACME.id}.json`)), "the sign-in is gone from this computer");
  await settled(8000);
  assert.equal(went("remember").length, 0, "nothing more goes into Acme, and nothing into Personal instead");

  // A new session in the folder: its calls to the model say Geniffy is off there, and the person, told already today, is
  // told again the next day.
  const again = await oc.start();
  await oc.prompt(again, "And did the weekly export run?");
  const { request } = await oc.step(again, ["It did."]);
  oc.end(again);
  await oc.quiet();
  assert.equal(oc.lines.length, 1, "said once");
  assert.match(request.system.at(-1).text, /^Geniffy memory is off in this folder: it saves into Acme, and this computer is no longer signed in to that team\./);
  fs.writeFileSync(path.join(home, "state.json"), JSON.stringify({ reminded_on: "2026-12-14" }));
  const tomorrow = await oc.start();
  await oc.step(tomorrow, ["Hello."]);
  oc.end(tomorrow);
  await oc.quiet();
  assert.deepEqual(oc.lines.slice(1).map((l) => l.description), ["Geniffy is off in this folder: it saves into Acme, and this computer " +
    `is no longer signed in to that team. To choose where it saves, ${AGAIN}`]);
  await oc.close();
  await settled(8000);
  assert.equal(went("remember").length, 0);

  // Personal goes on as before, and the folder saves into Personal once that is chosen in it.
  const notes = await openCode1({ dir: f.notes });
  assert.match((await notes.system(await notes.start())).at(-1), /^You have this user's Geniffy memory/);
  assert.match((await login(f.shipments, PERSONAL)).out, /Signed in to Geniffy\./);
  const one = await openCode1({ dir: f.shipments });
  const sid = await one.start();
  await turn(one, sid, "From now on this repository is my own fork.");
  assert.ok(await until(() => saved(sid).length));
  assert.deepEqual(went("remember"), [["shipments", null]]);
});

test("a refresh refused because its person left the team is said where it happens, once", async () => {
  const f = folders();
  await login(f.shipments, ACME);
  const file = path.join(home, "places", `${ACME.id}.json`);
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), expires_at: Date.now() - 1000 }));
  fake.s.left.add(ACME.id);
  const oc = await openCode1({ dir: f.shipments });
  const sid = await opened(oc);
  assert.deepEqual(oc.toasts.filter((t) => !t.message.startsWith("Geniffy: ")).map((t) => [t.message, t.variant]),
                   [['You\'re no longer in Acme. Sign in again to choose where your agent saves: type "geniffy login" in OpenCode.', "warning"]]);
  assert.ok(!fs.existsSync(file), "the sign-in is gone from this computer");
  await turn(oc, sid, "And did the weekly export run?");
  await opened(oc);
  assert.equal(oc.told().length, 1, "said once");
  await oc.prompt(sid, "geniffy status");
  assert.match(oc.told().at(-1), /^Geniffy for OpenCode \d+\.\d+\.\d+\.\nNot signed in/, "no other place on this computer");
});

test("a sign-in from an add-on before teams counts as Personal until Geniffy says where it saves", async () => {
  const f = folders();
  signedIn();                                                // credentials.json, with no place in it
  fake.s.refresh.set("gnf_rt_test", { family: "old", used: false });
  fake.s.placeOf.set("old", ACME);                           // signed in to Acme with 0.5, after Geniffy had teams
  const oc = await openCode1({ dir: f.notes });
  assert.match((await oc.system(await oc.start())).at(-1), /^You have this user's Geniffy memory/);
  assert.ok(!fs.existsSync(path.join(home, "projects.json")), "not placed until it is known where it saves");
  const creds = JSON.parse(fs.readFileSync(path.join(home, "credentials.json"), "utf8"));
  fs.writeFileSync(path.join(home, "credentials.json"), JSON.stringify({ ...creds, expires_at: Date.now() - 1000 }));
  const sid = await oc.start();                              // its first read refreshes the sign-in, and Geniffy says where
  assert.match((await oc.system(sid)).at(-1), /^You have the Geniffy memory of Acme, a team this user is in/, "named as it was read");
  assert.ok(!fs.existsSync(path.join(home, "credentials.json")), "it was Acme's all along");
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, "places", `${ACME.id}.json`), "utf8")).place.name, "Acme");
  await oc.prompt(sid, "geniffy status");
  assert.match(oc.told().at(-1), /\nThis folder saves into Acme\.\nSigned in on this computer to Acme\.\n/);
});

test("a save goes where its session went, whichever folder sends it later", async () => {
  const f = folders();
  await login(f.notes, PERSONAL);
  await login(f.shipments, ACME);
  fake.s.refuseAfter = 0;                                    // the network goes as the turn ends
  const shipments = await openCode1({ dir: f.shipments });
  const s = await shipments.start();
  await turn(shipments, s, "The customs form changed this week, use v2.");
  await settled(8000);
  const waiting = fs.readdirSync(path.join(home, "turns")).filter((name) => name.endsWith(".job.json"))
    .map((name) => JSON.parse(fs.readFileSync(path.join(home, "turns", name), "utf8")));
  assert.equal(waiting.length, 1);
  assert.deepEqual(waiting[0].place, ACME);
  fake.s.refuseAfter = null;
  assert.equal((await login(f.shipments, PERSONAL)).code, 0);   // the folder saves into Personal from now on
  const notes = await openCode1({ dir: f.notes });
  await opened(notes);                                       // a Personal folder sends what was left
  assert.ok(await until(() => fake.s.remembered.length === 1), "sent once it could be");
  assert.deepEqual([...new Set(went("remember").map(([name, place]) => `${name} ${place}`))], [`shipments ${ACME.id}`],
                   "tried twice, both times into Acme");
});

test("signed in to two teams and not to Personal, a folder no one chose for waits", async () => {
  const f = folders();
  const globex = repo("site", "git@gitlab.com:globex/site.git");
  await login(f.shipments, ACME);
  await login(globex, GLOBEX);
  const loose = await openCode1({ dir: f.loose });
  const sid = await opened(loose);
  assert.deepEqual(loose.toasts.filter((t) => !t.message.startsWith("Geniffy: ")).map((t) => [t.message, t.variant]), [["Geniffy is off in this folder: this computer is signed in to " +
    `Acme and Globex, and no place was chosen for this folder. To choose where it saves, ${AGAIN}`, "warning"]]);
  await turn(loose, sid, "Nothing here should go to either company.");
  await settled(8000);
  assert.equal(went("remember").length, 0);
  await loose.prompt(sid, "geniffy status");
  assert.match(loose.told().at(-1), /^Geniffy for OpenCode \d+\.\d+\.\d+\.\nGeniffy is off in this folder: .*\nSigned in on this computer to Acme and Globex\.$/);
  const billing = await openCode1({ dir: f.billing });       // github.com/acme, never used: Acme's
  const b = await billing.start();
  await turn(billing, b, "Billing runs on the first.");
  assert.ok(await until(() => saved(b).length));
  assert.deepEqual(went("remember"), [["billing", ACME.id]]);
});
