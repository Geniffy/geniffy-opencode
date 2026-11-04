# Changelog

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
