// Geniffy for OpenCode. Add it to opencode.json ("plugin": ["opencode-geniffy"], or "plugins" in OpenCode 2), and OpenCode
// remembers: each session opens with what Geniffy knows about the project, a fix it proved before comes beside the same
// error, and what was said and done is saved when a turn is over.
//
// One package for both versions of OpenCode, which load this same file: version 1 calls server, version 2 calls setup.
import { server } from "./scripts/v1.mjs";
import { setup } from "./scripts/v2.mjs";

export default { id: "geniffy", server, setup };
