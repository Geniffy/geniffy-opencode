// What a person installs is whole: the version is the same wherever it is said, the package holds what both versions
// of OpenCode load and nothing of the tests, both entry points load and give OpenCode the plugin it asks for, the
// memory server is Geniffy's own over HTTPS, and nothing private (a path on someone's computer, a key) is in it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PKG = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const files = (dir) => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? files(p) : [p];
});

// What `npm pack` would put in the package, from package.json's own list (npm adds package.json itself).
function packed() {
  const r = spawnSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
    cwd: ROOT, encoding: "utf8", shell: process.platform === "win32", timeout: 120_000,
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.slice(r.stdout.indexOf("[")))[0].files.map((f) => f.path.replace(/\\/g, "/"));
}

test("the version is the same in the package and at the top of the changelog", () => {
  const top = readFileSync(join(ROOT, "CHANGELOG.md"), "utf8").match(/^## (\d+\.\d+\.\d+)/m)?.[1];
  assert.match(PKG.version, /^\d+\.\d+\.\d+$/);
  assert.equal(top, PKG.version);
});

test("the package holds what OpenCode loads, and nothing of the tests", () => {
  const got = packed();
  for (const f of ["package.json", "index.mjs", "server.mjs", "README.md", "LICENSE", "CHANGELOG.md", "scripts/v1.mjs",
    "scripts/v2.mjs", "scripts/core/lib.mjs"]) assert.ok(got.includes(f), `${f} is not in the package`);
  const scripts = files(join(ROOT, "scripts")).map((f) => relative(ROOT, f).replace(/\\/g, "/"));
  for (const f of scripts) assert.ok(got.includes(f), `${f} is not in the package`);
  assert.deepEqual(got.filter((f) => f.startsWith("test/") || f.startsWith(".")), []);
});

test("every module loads, and both entry points give OpenCode a plugin", async () => {
  for (const f of ["index.mjs", "server.mjs", ...files(join(ROOT, "scripts")).map((x) => relative(ROOT, x))]
    .filter((x) => x.endsWith(".mjs"))) {
    const r = spawnSync(process.execPath, ["--check", join(ROOT, f)], { encoding: "utf8" });
    assert.equal(r.status, 0, `${f}: ${r.stderr}`);
  }
  const v1 = await import(pathToFileURL(join(ROOT, "index.mjs")).href);
  assert.deepEqual(Object.keys(v1), ["default"], "OpenCode 1 takes every export of the main file for a plugin");
  assert.equal(typeof v1.default, "function");
  const both = (await import(pathToFileURL(join(ROOT, "server.mjs")).href)).default;
  assert.equal(both.id, "geniffy");
  assert.equal(typeof both.server, "function");
  assert.equal(typeof both.setup, "function");
  assert.equal(PKG.main, "./index.mjs");
  assert.deepEqual(PKG.exports, { ".": "./index.mjs", "./server": "./server.mjs" });
});

test("the memory server is Geniffy's own, over HTTPS", async () => {
  const saved = process.env.GENIFFY_API_URL;
  delete process.env.GENIFFY_API_URL;
  try {
    const { MCP_URL } = await import(`${pathToFileURL(join(ROOT, "scripts", "core", "lib.mjs")).href}?install`);
    assert.equal(MCP_URL, "https://api.geniffy.com/mcp");
  } finally {
    if (saved !== undefined) process.env.GENIFFY_API_URL = saved;
  }
});

test("nothing private is in the package: no path on someone's computer, no key", () => {
  // a real person's folder; an example's ("/c:/Users/you/app") is fine
  const person = String.raw`(?!(?:you|me|name|user|someone)\b)[a-z][\w.-]*`;
  const private_ = [new RegExp(String.raw`[A-Z]:\\{1,2}Users\\{1,2}${person}`, "i"), new RegExp(`/Users/${person}/`),
    new RegExp(`/home/${person}/`),
    /gnf_(live|test)_[A-Za-z0-9_-]{20,}/, /gme_[A-Za-z0-9]{40,}/, /sk-ant-[A-Za-z0-9_-]{20,}/, /AKIA[0-9A-Z]{16}/,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/];
  for (const f of packed()) {
    const text = readFileSync(join(ROOT, f), "utf8");
    for (const re of private_) assert.doesNotMatch(text, re, `${f} holds ${re}`);
  }
});
