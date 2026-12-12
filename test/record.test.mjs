// What a coding session's turns become before they leave the computer: secrets out (by their shape and by their name),
// a file or a command that holds them not sent at all, the lines an edit changed beside it, long text cut to what says
// something, tokens added up by model, and long sessions in parts. The same tests in every Geniffy add-on.
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { holdsSecrets, printsSecrets, scrub, scrubAll } from "../scripts/core/scrub.mjs";
import {
  addUse, batches, changesInPatch, cleanRemote, joinUse, linesChanged, placeOf, printed, saidText, toolCall, toolResult, worthSaving,
} from "../scripts/core/record.mjs";
import { readsFailed } from "../scripts/core/skills.mjs";

const GONE = "[secret removed]";
// no test line may look like a real key to a scanner, so the value is put in here
const v = (text, value = ["hunter2", "hunter"].join("")) => text.replaceAll("{}", value);
const dir = path.join(os.homedir(), "Desktop", "demo-app");

test("a secret is found by its name, whatever it looks like, and its name stays", () => {
  for (const line of [
    "DB_PASSWORD={}", "POSTGRES_PASSWORD: '{}'", "STRIPE_SECRET={}1", "MY_API_KEY={}", '"db_password": "{}"', "PGPASSWORD={} psql",
    '-H "Authorization: Basic {}=="', "curl -u admin:{} https://x", "x-api-key: {}", "secretKey: '{}'", "DATABASE_URL=postgres://u:{}@h/db",
    "https://user:{}@github.com/a/b", "mysql --password {} -h x", "mysql -u root -p{} db", "sshpass -p '{}' ssh x", "redis-cli -h x -a {}",
    "deploy --token={}", "deploy --token {}", "the password is {}", "stripe.api_key = '{}'", "const jwtSecret = `{}`;",
    "?access_token={}&x=1", "//registry.npmjs.org/:_authToken={}", "CREATE USER x WITH PASSWORD '{}';", "Set-Cookie: sid={}; Path=/",
    "VAULT_SECRET_ID={}", "AccountKey={}==;EndpointSuffix=x",
    '{\\"db_password\\": \\"{}\\"}',                                        // code inside a tool's JSON
  ].map((l) => v(l))) {
    const out = scrub(line);
    assert.ok(out.includes(GONE) && !out.includes("hunter"), `${line} -> ${out}`);
    assert.equal(scrub(out), out, "taking them out twice changes nothing");
  }
});

test("what only talks about a secret stays as it is: code, types, counts, places, sentences", () => {
  for (const line of [
    "token: string;", "const token = getToken();", "max_tokens=4096", '"total_tokens": 4198231,', "api_key: process.env.OPENAI_API_KEY,",
    'token = os.environ["GITHUB_TOKEN"]', "Our password policy needs 12 characters.", "--token $GITHUB_TOKEN", "token: ${{ secrets.NPM_TOKEN }}",
    'secretName: "my-db-secret"', "docker run -u 1000:1000 img", "the password is wrong", "password: str = Field(min_length=12)",
    'token_type_hint: "refresh_token"', "PASSWORD_RESET_URL=https://x.dev/reset", "password: hashedPassword,", 'credentials: "include",',
    "POSTGRES_PASSWORD_FILE=/run/secrets/db_password", 'tokenizer = "gpt2-medium"', "password: z.string().min(8)", "mysql -p 3306",
    "docker login --password-stdin", "tokens_per_second: 48.21", 'password: "Enter your password"', "self.token = self.read_token()",
    "http://localhost:3000/@scope/x",
  ]) assert.equal(scrub(line), line);
});

test("a very long line is read quickly", () => {
  for (const s of ["-".repeat(300_000), "token:".repeat(50_000), "\"'".repeat(150_000), "mysql ".repeat(50_000), "://a:".repeat(50_000)]) {
    const t = performance.now();
    scrub(s);
    assert.ok(performance.now() - t < 3000, s.slice(0, 12));
  }
  for (const s of ["\r".repeat(300_000), "a\r".repeat(150_000) + "\n", "\u001b]".repeat(150_000), "\u001b[1;".repeat(100_000), "a\b".repeat(150_000), "x".repeat(300_000) + "\r\n"]) {
    const t = performance.now();
    printed(s);
    assert.ok(performance.now() - t < 1000, JSON.stringify(s.slice(0, 6)));
  }
});

test("what a command printed is kept as a person reads it: no colour codes, a progress bar as it ended, a file as it is", () => {
  const out = (output, more = {}) => toolResult({ name: "Bash", input: { command: "npm test" }, output, ...more }).content;
  assert.equal(out("\u001b[31mFAIL\u001b[0m src/a.test.ts\r\n\u001b[1;38;5;2m✓\u001b[39m b"), "FAIL src/a.test.ts\n✓ b");
  assert.equal(out("Building\n\u001b[2K 10%\r\u001b[2K 55%\r100% done\r\nok"), "Building\n100% done\nok");
  assert.equal(out("O\u0000S\u0000 \r\r\nready"), "OS \nready", "as wmic prints it");
  assert.equal(out("one\rtwo\rthree"), "one\ntwo\nthree", "with no other line ends, each is a line");
  assert.equal(out("\u001b]0;npm test\u0007\u001b]8;;https://x.dev\u001b\\the docs\u001b]8;;\u001b\\, N\bNA\bA"), "the docs, NA");
  assert.equal(out("\u001b[31mError: x\u001b[0m", { failed: true }), "Failed: Error: x");
  assert.equal(toolResult({ name: "Read", input: { file_path: "a.csv" }, output: "a\rb\nc" }).content, "a\rb\nc", "a file's text is its own");
  assert.ok(readsFailed("\u001b[1m\u001b[31mError: x\u001b[0m"), "an error behind its colours is still one");
  assert.ok(!readsFailed("\u001b[32mall good\u001b[0m"));
});

test("a file that holds secrets, and a command that prints one, are known", () => {
  for (const f of [".env", "app/.env.local", "C:\\x\\.env.production", "config/secrets.yaml", "deploy.pem", "~/.ssh/id_ed25519"]) assert.ok(holdsSecrets(f), f);
  for (const f of [".env.example", "src/secrets.ts", "id_rsa.pub", "environment.ts"]) assert.ok(!holdsSecrets(f), f);
  for (const c of ["cat .env", "cd app && cat .env.local | head", "echo $DB_PASSWORD", "printenv STRIPE_SECRET_KEY", "git show HEAD:.env",
    "gcloud auth print-access-token", "vault kv get secret/app", "Write-Host $env:API_KEY", "Get-Content .env"]) assert.ok(printsSecrets(c), c);
  for (const c of ["cat .env.example", "source .env && npm test", "echo $GITHUB_TOKEN | docker login --password-stdin", 'git commit -m "add .env to gitignore"',
    "docker run --env-file .env app", "cat src/token.ts", "ls -la .env"]) assert.ok(!printsSecrets(c), c);
});

test("nothing in a file that holds secrets is sent, nor what a command printed of one, only that it failed and how", () => {
  const env = path.join(dir, ".env");
  const call = toolCall({ id: "t1", name: "Write", dir, input: { file_path: env, content: v("A=1\nDB_PASSWORD={}\nC=3") } });
  assert.equal(call.content, '{"file_path":".env"}');
  assert.deepEqual(call.detail, { files: [{ path: ".env", added: 3, removed: 0, hunks: [] }] }, "how many lines, and not one of them");
  assert.equal(toolResult({ id: "t1", name: "Read", input: { file_path: env }, output: "1  A=1" }).content, "(not sent: it holds secrets)");
  assert.equal(toolResult({ name: "Bash", input: { command: "cat .env" }, output: "A=1" }).content, "(not sent: it holds secrets)");
  assert.equal(toolResult({ name: "Bash", input: { command: "cat .env" }, output: "cat: .env: No such file", failed: true }).content,
               "Failed: cat: .env: No such file");
  const patch = toolCall({ name: "apply_patch", dir, input: "*** Begin Patch\n*** Update File: .env\n@@\n-K=1\n+K=2\n*** End Patch" });
  assert.equal(patch.content, "*** Update File: .env");
  assert.equal(patch.detail.files[0].hunks.length, 0);
});

test("an edit says which lines changed, a file is named as its project names it, and a long one is cut and counted", () => {
  const file = path.join(dir, "src", "a.ts");
  const edit = toolCall({ id: "t1", name: "Edit", dir, input: { file_path: file, old_string: "one\ntwo\nthree\n", new_string: v("one\nkey = '{}'\nthree\nfour\n").replace("key", "api_key") } });
  assert.deepEqual(edit.detail, { files: [{ path: "src/a.ts", added: 2, removed: 1,
    hunks: [{ was: "one\ntwo\nthree\n", now: `one\napi_key = '${GONE}'\nthree\nfour\n` }] }] });
  assert.ok(edit.content.startsWith('{"file_path":"src/a.ts"') && edit.tool_call_id === "t1");
  const write = toolCall({ name: "Write", dir, input: { file_path: "big.txt", content: Array.from({ length: 5000 }, (_, i) => `line ${i}`).join("\n") } });
  const [big] = write.detail.files;
  assert.equal(big.added, 5000);
  assert.ok(big.hunks[0].now.length <= 2000 && /\n… 4,\d{3} more lines$/.test(big.hunks[0].now));
  const many = toolCall({ name: "MultiEdit", dir, input: { file_path: file, edits: Array.from({ length: 30 }, (_, i) =>
    ({ old_string: `a${i}\n${"p".repeat(300)}`, new_string: `b${i}\n${"p".repeat(300)}` })) } });
  assert.equal(many.detail.files[0].added, 30, "every change counted, the first twelve shown");
  assert.equal(many.detail.files[0].hunks.length, 12);
  assert.ok(JSON.stringify(toolCall({ name: "Edit", dir, input: { file_path: "q.json", old_string: '"\\'.repeat(900), new_string: '\\"'.repeat(900) } }).detail).length < 20_000);
  assert.deepEqual(linesChanged("a\nb\nc\n", "a\nc\nd\n"), { added: 1, removed: 1 });
  const home = os.homedir();
  assert.equal(placeOf(path.join(home, "notes.md"), dir), "~/notes.md");
  assert.equal(placeOf("/etc/hosts", dir), "/etc/hosts");
  if (process.platform === "win32") assert.equal(placeOf(file.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`).replaceAll("\\", "/"), dir), "src/a.ts", "Git Bash's way");
});

test("a patch says the same of each file it touches", () => {
  const files = changesInPatch("*** Begin Patch\n*** Update File: src/x.py\n@@ def f():\n-    return 1\n+    return 2\n*** Add File: y.txt\n+hello\n*** End Patch");
  assert.deepEqual(files.map((f) => [f.path, f.added, f.removed]), [["src/x.py", 1, 1], ["y.txt", 1, 0]]);
  assert.deepEqual(changesInPatch("--- a/src/z.ts\n+++ b/src/z.ts\n@@ -1,2 +1,2 @@\n const a = 1;\n-const b = 2;\n+const b = 3;\n"),
                   [{ path: "src/z.ts", added: 1, removed: 1, hunks: [{ was: "const a = 1;\nconst b = 2;", now: "const a = 1;\nconst b = 3;" }] }]);
});

test("GENIFFY_EDIT_LINES=off: which file and how many lines, and never the lines", () => {
  process.env.GENIFFY_EDIT_LINES = "off";
  try {
    const input = { file_path: path.join(dir, "a.ts"), old_string: "one", new_string: "two\nthree" };
    const call = toolCall({ name: "Edit", dir, input });
    assert.equal(call.content, '{"file_path":"a.ts"}');
    assert.deepEqual(call.detail, { files: [{ path: "a.ts", added: 2, removed: 1, hunks: [] }] });
    assert.equal(toolResult({ name: "Edit", input, output: "a.ts updated:\n1 two" }).content, "(lines not sent)");
  } finally {
    delete process.env.GENIFFY_EDIT_LINES;
  }
});

test("a long command goes whole beside its short form, a long code block keeps its start and end", () => {
  const command = "set -e\n" + Array.from({ length: 40 }, (_, i) => v(`run step ${i} --token {}`)).join("\n");
  const call = toolCall({ name: "Bash", dir, input: { command } });
  assert.ok(call.content.length < 480 && call.detail.command.startsWith("set -e\nrun step 0 --token [secret removed]"));
  assert.ok(call.detail.command.length <= 4000 && !JSON.stringify(call).includes("hunter"));
  assert.equal(toolCall({ name: "Bash", dir, input: { command: "npm test" } }).detail, undefined, "a short one is all in its text");
  const text = saidText("Here:\n```js\n" + "let x = 1;\n".repeat(400) + "```\nDone.");
  assert.ok(text.length < 1400 && text.endsWith("Done.") && text.includes("characters cut"));
});

test("tokens are added up by model, a long prompt apart, and two totals make one", () => {
  const total = {};
  addUse(total, "claude-haiku-5-5", { input: 10, cache_read: 120_000, output: 5 });
  addUse(total, "claude-haiku-5-5", { input: 10, output: 5 });
  addUse(total, "gpt-5.5", { input: 120_000, output: 5 });
  addUse(total, "", { input: 1 });
  addUse(total, "claude-opus-5-5", { input: 0, output: 0 });
  assert.deepEqual(total, { "claude-haiku-5-5": { long: { input: 10, cache_read: 120_000, output: 5 }, input: 10, output: 5 },
                            "gpt-5.5": { input: 120_000, output: 5 } });
  assert.deepEqual(joinUse(total, total)["claude-haiku-5-5"], { long: { input: 20, cache_read: 240_000, output: 10 }, input: 20, output: 10 });
  assert.equal(total["claude-haiku-5-5"].input, 10, "neither of them changes");
});

test("a long session goes in parts the memory server takes, in order, and a word or two waits", () => {
  const turns = Array.from({ length: 1000 }, (_, i) => ({ role: "user", content: `turn ${i}` }));
  const parts = batches(turns);
  assert.ok(parts.length >= 4 && parts.every((p) => p.length <= 400));
  assert.deepEqual(parts.flat(), turns);
  const heavy = Array.from({ length: 60 }, (_, i) => ({ role: "tool", name: "Bash", content: "x".repeat(9000), i }));
  assert.ok(batches(heavy).every((p) => p.reduce((n, m) => n + m.content.length, 0) <= 300_000));
  assert.ok(!worthSaving([{ role: "user", content: "hi" }, { role: "assistant", content: "Hello!" }]));
  assert.ok(worthSaving([{ role: "user", content: "fix it" }, { role: "tool_call", name: "Bash", content: "{}" }]));
});

test("a tool's input is cleaned text by text, and a remote never keeps its token", () => {
  assert.deepEqual(scrubAll({ command: v('export DB_PASSWORD="{}" && x'), n: 3 }), { command: `export DB_PASSWORD="${GONE}" && x`, n: 3 });
  assert.equal(cleanRemote("https://x-access-token:s3cr3t@github.com/acme/shipments.git"), "https://github.com/acme/shipments.git");
  assert.equal(cleanRemote("git@github.com:acme/shipments.git"), "github.com:acme/shipments.git");
});
