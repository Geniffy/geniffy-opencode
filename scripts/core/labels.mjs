// What Geniffy did, in the same words in every agent: Claude Code, Codex, Cursor and OpenCode, and the line ChatGPT shows
// while a Geniffy tool runs. While it looks; what it recalled; that it holds nothing for the work yet; that it could not
// be reached; and what a session's saves taught, counted once Geniffy has learned it. Never a line for work that did not
// happen. The same file in every Geniffy add-on.
export const RETRIEVING = "Geniffy: retrieving relevant memories";
export const NOTHING = "Geniffy: nothing relevant yet";
export const UNREACHABLE = "Geniffy: could not reach memory, so nothing was recalled";

const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const memories = (n) => count(n, "memory", "memories");
const and = (parts) => (parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0]);
const some = (n) => Number.isInteger(n) && n > 0;

// "Geniffy: recalled 2 memories", and "… about calm.css" before an edit
export const recalled = (n, about = "") => `Geniffy: recalled ${memories(n)}${about ? ` about ${about}` : ""}`;
export const saved = (n) => `Geniffy: saved ${memories(n)}`;

// A session opens: what its briefing held ("Geniffy: recalled where things stand, 2 things due, 3 earlier episodes and 5
// memories"), or that nothing is there for the project yet. held: the briefing said something; place: the memory it
// came from, named when it is a team's or the computer saves into more than one.
export function opened({ now = 0, due = 0, episodes = 0, lessons = 0, memories: m = 0, held = false } = {}, place = "") {
  const parts = [some(now) && "where things stand", some(due) && `${count(due, "thing")} due`,
                 some(episodes) && count(episodes, "earlier episode"), some(lessons) && count(lessons, "lesson"),
                 some(m) && memories(m)].filter(Boolean);
  if (!parts.length && !held) return `${NOTHING}${place ? ` in ${place}` : ""}`;
  return `Geniffy: recalled ${parts.length ? and(parts) : "this project's briefing"}${place ? ` from ${place}` : ""}`;
}

// The line that closes a session, said as the next one opens, since no agent shows a line as a session closes: what the
// last session here taught that still holds, and its page. Nothing when it taught nothing.
export function lastSession(last) {
  const n = last?.memories, url = last?.url;
  if (!some(n) || typeof url !== "string" || !/^https?:\/\/\S+$/.test(url)) return null;
  return `Geniffy: your last session here saved ${memories(n)}. Review them: ${url}`;
}

// After Geniffy was asked what bears on a prompt: found is how many things it recalled (0 for none), or null when it
// could not be reached; kept is what this session's saves have taught so far, when Geniffy said. notes is what the
// session was told before, kept by the add-on. Resolves to the lines to say and the notes to keep: a failure once a
// session, a save as the number grows, and nothing for a prompt nothing bears on (the opening says when nothing is there
// yet; most prompts are like that).
export function afterRecall(notes, found, kept) {
  const before = notes || {}, next = { ...before }, lines = [];
  if (found === null) {
    if (!before.unreachable) lines.push(UNREACHABLE);
    next.unreachable = true;
  } else if (some(found)) {
    lines.push(recalled(found));
  }
  const had = Number.isInteger(before.saved) ? before.saved : 0;
  if (Number.isInteger(kept) && kept >= 0 && kept !== had) {
    if (kept > had) lines.push(saved(kept - had));
    next.saved = kept;
  }
  return { lines, notes: next };
}
