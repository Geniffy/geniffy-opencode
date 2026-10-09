// Saves one turn from the outbox (core/outbox.mjs) and deletes it first, so it can never be sent twice. A turn an
// older version left as prompts and a reply is saved the way it was written.
import fs from "node:fs";
import { save, saveMessages } from "./memory.mjs";

const file = process.argv[2];
let turn = null;
try {
  turn = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.rmSync(file, { force: true });
} catch {}
if (turn?.messages) await saveMessages(turn.messages, turn.cwd, turn.session);
else if (turn) await save(turn.prompts, turn.reply, turn.cwd, turn.session);
