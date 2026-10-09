// What a session starts with, and what a finished turn leaves behind: the two things every Geniffy plugin
// does, whatever app it lives in.
import { batches, canSave, credentials, exchange, projectName, setState, tool, worthSaving } from "./lib.mjs";
import { SIGN_IN, TOOL_NAME } from "./tool.mjs";

const words = (item) => (typeof item === "string" ? item : item?.value || item?.text || "").trim();
const when = (m) => String(m.said_at || m.learned_at || "").slice(0, 10);

export const SIGNED_OUT = `The Geniffy memory plugin is installed but not signed in, so nothing is remembered yet. ` +
  `If the user asks about memory, tell them to ${SIGN_IN}.`;

const INTRO = "You have this user's Geniffy memory: what they and their AI tools went through before, each part from a " +
  "real source. Use it when it helps and don't recite it. When it doesn't cover something, say so instead of " +
  "guessing. The Geniffy memory tools can find more (briefing with a cue, search, ask).";
const BUDGET = 5000;

// The note a session starts with: Geniffy's briefing for this project (where things stand, what is due, the rules
// and lessons that apply, what happened last time, then the memories), or, from a Geniffy without the briefing,
// what lasts about the person, what is going on now, and what earlier work on this project left behind.
// Resolves to { signedIn, total, text, what }.
export async function recall(cwd) {
  if (!credentials()) return { signedIn: false, total: 0, text: SIGNED_OUT };
  const project = projectName(cwd);
  try {
    const b = await tool("briefing", { project, budget_chars: BUDGET }, { timeoutMs: 8000 });
    if (b && typeof b.briefing === "string") {
      const text = b.briefing.trim();
      const n = (k) => (Array.isArray(b[k]) ? b[k].length : 0);
      return {
        signedIn: true, total: text ? 1 : 0, what: "briefing",
        text: text ? `${INTRO}\n\n${text}`.slice(0, BUDGET + INTRO.length + 2)
          : `This user's Geniffy memory is connected, and holds nothing yet about them or ${project}. It learns from this session.`,
        counts: { now: n("now"), due: n("due"), episodes: n("episodes"), memories: n("memories") },
      };
    }
  } catch (err) {
    if (err?.name === "NotSignedIn" && !credentials()) return { signedIn: false, total: 0, text: SIGNED_OUT };
  }
  const [profile, found] = await Promise.allSettled([
    tool("profile", {}, { timeoutMs: 6000 }),
    tool("search", { query: project, limit: 10 }, { timeoutMs: 6000 }),
  ]);
  if ([profile, found].some((r) => r.status === "rejected" && r.reason?.name === "NotSignedIn") && !credentials()) {
    return { signedIn: false, total: 0, text: SIGNED_OUT };
  }

  const lasting = profile.status === "fulfilled" ? (profile.value.lasting || []).map(words).filter(Boolean).slice(0, 8) : [];
  const current = profile.status === "fulfilled" ? (profile.value.current || []).map(words).filter(Boolean).slice(0, 5) : [];
  // Search ranks without judging, so only what belongs to this project is kept: memories saved from its own
  // sessions, or ones that name it.
  const named = new RegExp(`\\b${project.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
  const projectMemories = found.status === "fulfilled"
    ? (found.value.results || []).filter((m) => named.test(m.text || "") || named.test(m.source?.title || "")).slice(0, 6)
    : [];

  const lines = [];
  if (lasting.length) lines.push("What lasts:", ...lasting.map((t) => `- ${t}`));
  if (current.length) lines.push("What is going on now:", ...current.map((t) => `- ${t}`));
  if (projectMemories.length) {
    lines.push(`From earlier work on ${project}:`, ...projectMemories.map((m) => `- ${m.text}${when(m) ? `  (${when(m)})` : ""}`));
  }
  const total = lasting.length + current.length + projectMemories.length;
  return {
    signedIn: true, total, what: "memories",
    text: total ? `${INTRO}\n\n${lines.join("\n")}`.slice(0, 2400)
      : `This user's Geniffy memory is connected, and holds nothing yet about them or ${project}. It learns from this session.`,
  };
}

// Saves a turn whole: what was said and every tool call and result (lib.mjs sessionMessages, turnMessages), under
// the project it was in. With the session's id, every turn of a session goes into one note for the whole session.
// `after(i)` is told when the i-th call of a long turn is saved, so a caller can remember how far it got.
// Resolves to true when something was saved.
export async function saveMessages(messages, cwd, session, after) {
  if (!canSave() || !messages?.length || !worthSaving(messages)) return false;
  const project = projectName(cwd);
  try {
    const parts = batches(messages);
    for (const [i, part] of parts.entries()) {
      const args = { messages: part.map(({ line, ...m }) => m), title: `${TOOL_NAME}: ${project}`, project };
      if (session) args.session = String(session).slice(0, 200);
      await tool("remember", args, { timeoutMs: 30000 });
      after?.(i, parts);
    }
    setState({ last_saved_at: new Date().toISOString(), last_saved_project: project, last_error: null });
    return true;
  } catch (err) {
    setState({ last_error: `${new Date().toISOString()} ${err.message}` });
    return false;
  }
}

// One finished turn as its prompts and final answer, who said what kept, secrets and code left out: what an app
// that shows nothing more of a turn gives.
export async function save(prompts, reply, cwd, session) {
  return saveMessages(exchange(prompts || [], reply) || [], cwd, session);
}
