// What makes this copy of the Geniffy core OpenCode's. Everything else in core/ is the same in the Cursor, Codex and OpenCode
// add-ons, and scrub, record, skills, lines, save and outbox are the same in Claude Code's too.
export const TOOL = "opencode"; // this computer's sign-in lives in ~/.geniffy/opencode
export const TOOL_NAME = "OpenCode"; // named on Geniffy's approval screen and in saved memories
export const SIGN_IN = 'type "geniffy login" in OpenCode';
export const MANIFEST = "../../package.json"; // where the add-on's version is, from here
export const COUNTS = true; // OpenCode says how many tokens each answer used
export const INSIDE = true; // OpenCode runs the add-on inside itself, so saves are done there too (outbox.mjs)
