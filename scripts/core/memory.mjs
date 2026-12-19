// What a session starts with: Geniffy's briefing for this project (where things stand, what is due, the rules and skills
// that apply, what happened last time, then the memories), or, from a Geniffy without the briefing, what lasts about the
// person, what is going on now, and what earlier work on this project left behind. From the place the folder saves into:
// the person's own memory, or a team's (places.mjs), which the hook named with workIn() first.
// The same file in the Cursor, Codex and OpenCode add-ons.
import { UNREACHABLE, lastSession, opened } from "./labels.mjs";
import { asking, credentials, offIn, placeName, places, projectName, setState, state, tool, where } from "./lib.mjs";
import { SIGN_IN } from "./tool.mjs";

const words = (item) => (typeof item === "string" ? item : item?.value || item?.text || "").trim();
const when = (m) => String(m.said_at || m.learned_at || "").slice(0, 10);

export const SIGNED_OUT = `The Geniffy memory plugin is installed but not signed in, so nothing is remembered yet. ` +
  `If the user asks about memory, tell them to ${SIGN_IN}.`;

// Signed in, but not to the place this folder saves into (a team's sign-in that ended), or to more than one team and no
// place chosen for it.
const offHere = (off) => `Geniffy memory is off in this folder: ${off} Nothing is saved from this session and nothing is ` +
  `recalled into it. If the user asks, tell them to ${SIGN_IN} from this folder to choose where it saves.`;
const signedOut = () => {
  const off = offIn(where());
  return { signedIn: false, total: 0, text: off ? offHere(off) : SIGNED_OUT };
};

const intro = (team) => (team
  ? `You have the Geniffy memory of ${team}, a team this user is in: what its people and their AI tools went through ` +
    "before, each part from a real source."
  : "You have this user's Geniffy memory: what they and their AI tools went through before, each part from a real " +
    "source.") + " Use it when it helps and don't recite it. When it doesn't cover something, say so instead of " +
  "guessing. The Geniffy memory tools can find more (briefing with a cue, search, ask).";
const BUDGET = 7000;

const missed = (team) => `${team ? `${team}'s` : "This user's"} Geniffy memory is connected, but did not answer just now, so ` +
  "nothing of it is here. The Geniffy memory tools may find it (briefing, search, ask).";

// session: so the Sessions page can show what this session was given. Resolves to { signedIn, total, text, what }, with
// missed when Geniffy could not be reached; and for the person's lines (opening), counts of what it held and last, the
// session before this one here.
export async function recall(cwd, session) {
  if (!credentials()) return signedOut();
  const project = projectName(cwd);
  // whose memory it is, once it was read: a sign-in kept by an add-on from before teams says at its refresh where it saves
  const team = () => (where().id ? where().name : null);
  const nothing = () => (team() ? `${team()}'s Geniffy memory is connected, and holds nothing yet about ${project}. It learns from this session.`
    : `This user's Geniffy memory is connected, and holds nothing yet about them or ${project}. It learns from this session.`);
  try {
    const b = await tool("briefing", { project, budget_chars: BUDGET, ...asking(session) }, { timeoutMs: 8000 });
    if (b && typeof b.briefing === "string") {
      const text = b.briefing.trim();
      const n = (k) => (Array.isArray(b[k]) ? b[k].length : 0);
      return {
        signedIn: true, total: text ? 1 : 0, what: "briefing",
        text: text ? `${intro(team())}\n\n${text}`.slice(0, BUDGET + intro(team()).length + 2) : nothing(),
        counts: { now: n("now"), due: n("due"), episodes: n("episodes"), lessons: n("lessons"), memories: n("memories"),
                  held: Boolean(text) },
        last: b.last_session || null,
      };
    }
  } catch (err) {
    if (err?.name === "NotSignedIn" && !credentials()) return signedOut();
  }
  const [profile, found] = await Promise.allSettled([
    tool("profile", {}, { timeoutMs: 6000 }),
    tool("search", { query: project, limit: 10 }, { timeoutMs: 6000 }),
  ]);
  if ([profile, found].some((r) => r.status === "rejected" && r.reason?.name === "NotSignedIn") && !credentials()) {
    return signedOut();
  }

  if (profile.status === "rejected" && found.status === "rejected") return { signedIn: true, total: 0, missed: true, text: missed(team()) };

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
  return { signedIn: true, total, what: "memories", text: total ? `${intro(team())}\n\n${lines.join("\n")}`.slice(0, 2400) : nothing(),
           counts: { memories: total, held: total > 0 } };
}

// What the person is told as a session opens, in the same words as in every agent (labels.mjs): what it recalled, or that
// nothing is there for the project yet, or that Geniffy could not be reached; and once, the line that closes the last
// session here, with its page. Nothing while signed out: that is said where the sign-in is looked at.
export function opening(told) {
  if (!told?.signedIn) return [];
  if (told.missed) return [UNREACHABLE];
  const at = where(), place = at.id || places.signIns().length > 1 ? placeName(at) : "";
  const lines = [opened(told.counts || {}, place)];
  const last = lastSession(told.last), seen = Array.isArray(state().closed) ? state().closed : [];
  if (last && !seen.includes(told.last.url)) {
    setState({ closed: [...seen, told.last.url].slice(-50) });
    lines.push(last);
  }
  return lines;
}
