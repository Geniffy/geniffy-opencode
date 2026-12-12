// What a session starts with: Geniffy's briefing for this project (where things stand, what is due, the rules and skills
// that apply, what happened last time, then the memories), or, from a Geniffy without the briefing, what lasts about the
// person, what is going on now, and what earlier work on this project left behind.
// The same file in the Cursor, Codex and OpenCode add-ons.
import { asking, credentials, projectName, tool } from "./lib.mjs";
import { SIGN_IN } from "./tool.mjs";

const words = (item) => (typeof item === "string" ? item : item?.value || item?.text || "").trim();
const when = (m) => String(m.said_at || m.learned_at || "").slice(0, 10);

export const SIGNED_OUT = `The Geniffy memory plugin is installed but not signed in, so nothing is remembered yet. ` +
  `If the user asks about memory, tell them to ${SIGN_IN}.`;

const INTRO = "You have this user's Geniffy memory: what they and their AI tools went through before, each part from a " +
  "real source. Use it when it helps and don't recite it. When it doesn't cover something, say so instead of " +
  "guessing. The Geniffy memory tools can find more (briefing with a cue, search, ask).";
const BUDGET = 7000;

const MISSED = "This user's Geniffy memory is connected, but did not answer just now, so nothing of it is here. The Geniffy " +
  "memory tools may find it (briefing, search, ask).";

// session: so the Sessions page can show what this session was given. Resolves to { signedIn, total, text, what }, with
// missed when Geniffy could not be reached.
export async function recall(cwd, session) {
  if (!credentials()) return { signedIn: false, total: 0, text: SIGNED_OUT };
  const project = projectName(cwd);
  const nothing = `This user's Geniffy memory is connected, and holds nothing yet about them or ${project}. It learns from this session.`;
  try {
    const b = await tool("briefing", { project, budget_chars: BUDGET, ...asking(session) }, { timeoutMs: 8000 });
    if (b && typeof b.briefing === "string") {
      const text = b.briefing.trim();
      const n = (k) => (Array.isArray(b[k]) ? b[k].length : 0);
      return {
        signedIn: true, total: text ? 1 : 0, what: "briefing",
        text: text ? `${INTRO}\n\n${text}`.slice(0, BUDGET + INTRO.length + 2) : nothing,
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

  if (profile.status === "rejected" && found.status === "rejected") return { signedIn: true, total: 0, missed: true, text: MISSED };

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
  return { signedIn: true, total, what: "memories", text: total ? `${INTRO}\n\n${lines.join("\n")}`.slice(0, 2400) : nothing };
}
