// "geniffy login", "geniffy status" and the rest, typed in the chat. A hook catches them before the model sees
// them, so they work the same in every app, with or without slash commands of its own.
// The same file in the Cursor, Codex and OpenCode add-ons.
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { read } from "./files.mjs";
import {
  CHOOSE, aboutPlaces, addonVersion, apiKey, call, credentials, discover, dropLogs, fetchWithin, listed, offLine, placeName, places,
  removeFile, savesInto, scrub, setState, signedInAnywhere, state, tool, where, workIn,
} from "./lib.mjs";
import { signIn } from "./signin.mjs";
import { SIGN_IN, TOOL_NAME } from "./tool.mjs";

const NAMES = ["login", "logout", "status", "pause", "resume", "help"];
const PATTERN = new RegExp(`^\\s*/?geniffy[\\s:_-]+(${NAMES.join("|")})\\s*\\.?\\s*$`, "i");
// "geniffy feedback" and what follows it, however many lines; "problem:" or "praise:" first says which it is
const FEEDBACK = /^\s*\/?geniffy[\s:_-]+feedback(?![\w-])[\s:,.-]*([\s\S]*)$/i;
const KIND = /^(idea|problem|praise)\s*[:-]\s*/i;
const MOST = 5000;   // what Geniffy takes in one message

// The command a prompt is, or null for an ordinary prompt.
export function command(prompt) {
  const typed = String(prompt || "");
  if (FEEDBACK.test(typed)) return "feedback";
  const m = PATTERN.exec(typed);
  return m ? m[1].toLowerCase() : null;
}

const LOGIN = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "login.mjs");

// `here`: run the sign-in in this process, for an app that keeps its plugins running (OpenCode, whose own
// binary is not Node), and tell `signedIn` how it ended. Otherwise it gets a process of its own, as a hook's process
// ends with the hook. dir: the folder the command was typed in, which signing in chooses a place for, and whose place
// status says. prompt: what was typed, for a command that carries words of its own (feedback).
export async function run(name, { here = false, dir = null, signedIn = () => {}, prompt = "" } = {}) {
  if (name === "login") {
    // The sign-in waits for the browser for up to five minutes, longer than an app waits for a hook, so it
    // runs on its own and the chat goes on.
    if (here) {
      signIn({ dir }).then(signedIn).catch(() => {});
    } else {
      const child = spawn(process.execPath, [LOGIN, ...(dir ? [dir] : [])], { detached: true, stdio: "ignore", env: process.env,
                                                                             windowsHide: true });
      child.on("error", () => {});
      child.unref();
    }
    return "Opening your browser to sign in to Geniffy. When the page says Connected, new chats start with what " +
      "Geniffy remembers and what you discuss is saved. (geniffy status shows where it stands.)";
  }
  if (name === "logout") return logout();
  if (name === "status") return status(dir);
  if (name === "feedback") return feedback(prompt, dir);
  if (name === "pause") {
    setState({ paused: true });
    removeFile("turns");
    return "Saving to Geniffy is paused. Chats still start with what it remembers. geniffy resume turns saving back on.";
  }
  if (name === "resume") {
    setState({ paused: false });
    return "Saving to Geniffy is back on, after every turn.";
  }
  return `Geniffy memory in ${TOOL_NAME}. Type: geniffy login (connect), geniffy status, geniffy pause, ` +
    "geniffy resume, geniffy logout, or geniffy feedback and what to tell the Geniffy team. To see or erase your " +
    "memory, open https://geniffy.com/app.";
}

// "geniffy feedback <words>": the words go to the Geniffy team as they were typed, through the memory server's feedback
// tool, which says who sent them, from which agent and on which plan. Anything shaped like a secret is taken out first,
// as from every save. An idea unless they start with "problem:" or "praise:".
async function feedback(prompt, dir) {
  let words = (FEEDBACK.exec(String(prompt || ""))?.[1] || "").trim();
  const kind = (KIND.exec(words)?.[1] || "idea").toLowerCase();
  words = scrub(words.replace(KIND, "")).trim();
  if (!words) {
    return "Type geniffy feedback and what you'd like the Geniffy team to know, in the same message. Start with " +
      "problem: or praise: to say which it is; anything else goes as an idea.";
  }
  if (words.length > MOST) return `That is more than Geniffy takes in one message (${MOST.toLocaleString("en-US")} characters). Send it in parts.`;
  if (!signedInAnywhere()) return `Not signed in to Geniffy: ${SIGN_IN}. Or write to the team from Help, Feedback in the Geniffy app.`;
  workIn(dir || process.cwd());
  try {
    const sent = await tool("feedback", { text: words, kind }, { timeoutMs: 10000 });
    return String(sent?.message || "Thank you. The Geniffy team reads every message.");
  } catch (err) {
    if (err.name === "NotSignedIn") return `The sign-in no longer works: ${SIGN_IN} again.`;
    // Geniffy's own words when it refused (too much this hour), else that it did not answer
    if (err.name === "ToolError" && !/^Geniffy answered HTTP/.test(err.message)) return err.message;
    return "Geniffy didn't answer just now. Try again in a minute, or use Help, Feedback in the Geniffy app.";
  }
}

// Every sign-in this computer keeps, one for each place, is ended at Geniffy and deleted here, with where each repository
// saves, so signing in again starts afresh.
async function logout() {
  if (apiKey()) return "GENIFFY_API_KEY is set, so there is no sign-in to end here. Unset it to stop using it.";
  const all = places.signIns();
  if (!all.length) return "Not signed in to Geniffy on this computer.";
  try {
    const meta = await discover();
    if (meta.revocation_endpoint) {
      await Promise.all(all.map((s) => {
        const creds = read(s.file);
        return creds?.refresh_token ? fetchWithin(meta.revocation_endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token: creds.refresh_token, token_type_hint: "refresh_token", client_id: creds.client_id }),
        }, 8000).catch(() => null) : null;
      }));
    }
  } catch {}
  places.forget();
  removeFile("turns");
  dropLogs();
  return (all.length > 1 || all[0].id
    ? `Signed out of Geniffy on this computer, from ${listed(all.map(placeName))}, and nothing more is saved from here.`
    : "Signed out of Geniffy on this computer, and nothing more is saved from here.") +
    " Your memory itself is unchanged: to see or erase it, open https://geniffy.com/app.";
}

// The add-on and its version first, as Claude Code's status says them, so a bug report can name which one it was;
// then where things stand.
async function status(dir) {
  const v = addonVersion();
  return `Geniffy for ${TOOL_NAME}${v ? ` ${v}` : ""}.\n${await standing(dir)}`;
}

// Whether this computer is signed in and saving, where this folder saves (Personal or a team) and why there, and what
// happened last.
async function standing(dir) {
  if (!signedInAnywhere()) return `Not signed in to Geniffy: ${SIGN_IN}.`;
  const at = workIn(dir || process.cwd()), lines = [];
  const everywhere = () => places.signIns().map(placeName);
  // the places this computer is signed in to, when that is more than Personal alone
  const signedInTo = () => {
    const all = everywhere();
    if (all.length > 1 || (all.length === 1 && all[0] !== "Personal")) lines.push(`Signed in on this computer to ${listed(all)}.`);
  };
  // why Geniffy is off in this folder, and what ended since the person was last told
  const off = (here) => {
    const said = aboutPlaces(here);
    lines.push(...said.once);
    if (said.off) lines.push(offLine(here));
    signedInTo();
    return lines.join("\n");
  };
  if (!credentials()) return off(at);
  let working = true;
  try {
    await call("ping", {}, { timeoutMs: 8000 });
  } catch (err) {
    working = err.name === "NotSignedIn" ? false : null;
  }
  // a team's sign-in Geniffy ended just now (its person left the team): why, and where things stand
  if (working === false && !credentials() && signedInAnywhere()) return off(workIn(dir || process.cwd()));
  const creds = credentials() || {};
  const s = state();
  const canWrite = String(creds.scope || "").includes("memory:write");
  const since = String(creds.signed_in_at || "").slice(0, 10);
  const who = creds.api_key ? "Using GENIFFY_API_KEY" : `Signed in to Geniffy${since ? ` since ${since}` : ""}`;
  lines.push(working === false ? (creds.api_key ? "GENIFFY_API_KEY was refused. Check it, or make a new one in the Geniffy app."
    : `The sign-in no longer works: ${SIGN_IN} again.`)
    : working === null ? `${who}, but Geniffy didn't answer just now.`
    : `${who}, ${canWrite ? "reading and saving" : "reading only"}.`);
  const now = where();   // a sign-in kept by an add-on from before teams says at its refresh where it saves
  if (!creds.api_key && working !== false && (now.id || everywhere().length > 1)) {
    lines.push(`${savesInto(now)}${everywhere().length > 1 ? ` To choose another place, ${CHOOSE}.` : ""}`);
    signedInTo();
  }
  lines.push(!canWrite ? "Saving: off (this sign-in allows reading only)."
    : s.paused ? "Saving: paused (geniffy resume turns it back on)." : "Saving: on, after every turn.");
  if (s.last_saved_at) lines.push(`Last saved: ${s.last_saved_at.replace("T", " ").slice(0, 16)} UTC, from ${s.last_saved_project}.`);
  if (s.last_error) lines.push(`Last problem: ${s.last_error}`);
  return lines.join("\n");
}
