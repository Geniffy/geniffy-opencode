# Changelog

## 0.7.0

- **What Geniffy did, in the same words in every agent**, in OpenCode 1 as a toast and now in OpenCode 2 too, as a
  line in the session once the turn is over. A session opens on what it recalled (`Geniffy: recalled where things
  stand, 2 things due and 5 memories`) or `Geniffy: nothing relevant yet` for a project it holds nothing about; a
  prompt says `Geniffy: recalled 2 memories` when something bears on it and nothing when nothing does; and as the
  session's saves teach Geniffy, the next prompt says `Geniffy: saved 3 memories`. A Geniffy that does not answer is
  said once a session (`Geniffy: could not reach memory, so nothing was recalled`), never as an empty memory. The next
  session here opens with the line that closes the last one, once: `Geniffy: your last session here saved 4 memories.
  Review them:` and its page. A fix for an error says `Geniffy: found a proven fix for this error`, and a file about to
  change `Geniffy: recalled 2 memories about calm.css`. Claude Code, Codex and Cursor say the same.

- **Feedback from OpenCode.** `geniffy feedback` and what you'd like the Geniffy team to know, in one message.
  Start with `problem:` or `praise:` to say which it is; anything else goes as an idea. The plugin sends your words as
  you typed them, a secret taken out first, and the model is only told it was sent. The team reads every message, and
  you hear from them when what you asked for ships. Nothing of it is saved to your memory.
- **`geniffy status` opens with the add-on and its version** (`Geniffy for OpenCode 0.7.0.`), as Claude
  Code's does, so a bug report can say which one it was.
- **Open for contributions.** A contributing guide, issue forms and a pull request template, and a test that what
  an install holds is whole: the version is the same wherever it is said, every script a hook runs is there and loads,
  the memory server is Geniffy's own, and nothing private is in what ships.

## 0.6.0

- **Your own memory and a team's.** In a team on Geniffy, `geniffy login` asks where the sign-in saves, Personal or the
  team, and the folder you typed it in saves there from then on. So do the other repositories of its owner on this
  computer (`github.com/acme`) that never had a place chosen, and a repository opened for the first time goes where its
  owner's others were chosen to go, else into Personal, and says so once. A repository keeps its place: a later sign-in
  never moves it unseen. This computer keeps one sign-in for each place; signing in to a place again ends the one
  before. `geniffy status` says where the folder saves and why, and a session's briefing says when it is a team's.
  OpenCode working in several folders at once keeps each to its own place.
- **Leaving a team.** When you leave a team, or its Admins remove you, the next call is refused and OpenCode says
  "You're no longer in Acme" once. The repositories that saved there save nothing until you choose a place for them
  again; nothing goes into Personal instead.
- **A save goes where its session went.** One sent later, from another folder, still goes to the place its session
  saved into.

## 0.5.0

- **OpenCode 2.** The same package works on OpenCode 1 and OpenCode 2. On OpenCode 2, list it under `plugins` in
  `opencode.json`. Every step of a session is written down as it happens and saved when the turn ends, the memory tools
  and the Geniffy commands are added, and a command's answer shows in the session without reaching the model.
- **Memory with every message.** What your memory holds that clearly bears on what you just asked goes with it, unseen on
  the screen: the memories, rules, skills and lessons, and what was tried before and did not work. Each thing once a
  session, and nothing at all when nothing clearly bears on it.
- **Before a file is changed.** When the agent reads a file that a fix that did not work changed, or that one of the
  project's rules names, it is told first, once a session. Nothing is stopped.
- **The opening briefing.** A session opens with Geniffy's briefing for the project: where things stand, what is due,
  the rules and skills that apply and what happened last time, then the memories.
- **Saving, as in the other add-ons.** Each turn is saved whole, with the tokens each model used, what each tool did and
  the lines an edit changed; secrets are removed on the computer; a save that could not be sent goes with the next.

## 0.4.2

- The shared skills code, as in the Claude Code add-on 0.5.1: every command a line runs is read, on each of its
  lines and after `&&`, `||` or `;`.

## 0.4.1

- **What did not work, beside what did.** When a command fails, Geniffy now also hands the agent what an earlier
  session tried for an error like it that did not work, with why and what worked instead (Geniffy 3.10). Attempts are
  checked against the code like skills: one whose file is gone is set aside.

## 0.4.0

- **Skills.** A fix that worked in a session (a test passed after the change) is kept with its steps, how to check it
  and its proof, and handed to the model the moment the same error appears: the fix is added to what the model sees of the command's result, the error's first and last lines
  and the command are sent, secrets removed, and nothing is said when no skill fits. A failure hidden behind a pipe
  (`npm test | tail`), which ends at exit code 0, is read from its output and counts too.
- **Skills keep score.** After a fix is handed out, the command (or one the fix names) passing counts as helped, and
  the same error coming back counts as not. A fix that fails three times without ever helping retires. What is kept
  on your computer meanwhile holds no line of the error, only a hash of it, and no secret from the command.
- **Checked against the code.** Before each session, every skill is checked against the code on disk: a file or
  function that is gone sets it aside, found again brings it back, and still gone a day later retires it.
- The `skills` memory tool reads without asking, like the other tools that only read.

## 0.3.0

- `GENIFFY_API_KEY` works instead of a sign-in, for a server or CI with no browser, and is used first.

## 0.2.0

- Every turn is saved whole: what you and OpenCode said, and every tool it ran with what came back, read from the
  session's messages. Secrets are removed and long code and output are cut to their start and end before anything leaves
  your computer. Geniffy learns facts only from what was said; the tool turns tell it what happened. Geniffy's own
  memory tools are left out, so the memory is never saved back into itself.
- Only what is new since the last save is sent; what happens while saving is paused is never sent, not even later.
- Each session is saved under its project, and opens with Geniffy's briefing for it: where things stand (goal,
  focus, open items, decisions, next steps), what is due, the rules and lessons that apply, what happened last time,
  then the memories. With an older Geniffy, it opens with your profile and this project's memories, as before.

## 0.1.1

- Every turn of a session now goes into one note for the whole session, instead of a new note for each turn. Your memory reads the same; a long session counts by what it says, not as one memory per turn.

## 0.1.0

The first release.

- The Geniffy memory tools in OpenCode: the plugin adds Geniffy's MCP server to your config.
- Type `geniffy login` once, and each session starts with what Geniffy remembers about you and the project.
- Each turn is saved in the background when the session goes idle, who said what kept, with secrets and code
  blocks left out.
- `geniffy status`, `geniffy pause`, `geniffy resume` and `geniffy logout`, typed in the chat.
- Runs inside OpenCode: nothing else to install.
