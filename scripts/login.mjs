// Signs this computer in to Geniffy (core/signin.mjs), by hand, in the folder to sign in from:
//   node scripts/login.mjs [folder]
// "geniffy login" typed in OpenCode signs in inside OpenCode itself, for the folder it was typed in.
import { signIn } from "./core/signin.mjs";

const result = await signIn({
  dir: process.argv[2] || process.cwd(),
  onUrl: (url) => console.log(`Opening your browser to sign in to Geniffy.\nIf it doesn't open, go to:\n${url}\n`),
});
console.log(result.message);
process.exit(result.ok ? 0 : 1);
