# Agent UI

A ChatGPT-style page for the AI agents you run in the terminal: Claude Code (every profile), Codex, Ollama, Copilot, or any other CLI.

## Start

```sh
npm install   # first time only
npm start
```

Open http://localhost:4180. Press Ctrl+C in the terminal to stop. Use another port with `PORT=5000 npm start`.

It uses the logins your CLIs already have. Chats are saved in `~/.agent-ui`.

## Terminal and back

- **Continue from terminal** in the sidebar lists your earlier Claude Code and Codex sessions. If you carry on with one in the terminal, open it from there again to load the new messages.
- **Open in terminal** in a chat copies the command that continues it there.

Don't use the same session in both places at the same moment.

## Permissions

Claude asks in the page before it does something that needs approval. Codex cannot ask when run this way, so you choose what it may do up front: read only, edit files in the folder, or full access.

## Files and images

Paste or drop them into the message box, or use the paperclip. Claude and Codex only. At most 10 at once and 25 MB per file. The agent gets a copy, kept in `~/.agent-ui` until you delete the chat; your original is not touched.

Claude reads PDFs and text itself. For Word, Excel and other formats both agents use the programs on this computer, so Claude may ask to run a command. To have a file changed, put it in the chat's folder instead.

## MCP servers

**MCP servers** in the sidebar gives Claude and Codex extra tools, in every chat here. Add a server by its web address, by the command that starts it, or by pasting the JSON from its instructions. If it needs a sign-in, each account signs in for itself.

Claude asks before it uses a tool, unless you gave it full access or allowed the tool for good. Codex decides by itself, and its read-only and folder limits do not apply to MCP servers.

The list, including any keys, is saved in `~/.agent-ui`, readable only by your user account. The CLIs' own settings are not changed, so these servers are not there when you use the CLI in the terminal. Servers you set up in the CLIs themselves keep working here.

## Voice

The microphone button types what you say. The button next to it starts voice mode: it sends when you pause, reads the reply aloud, then listens again. Permissions always need a click.

This uses the browser's own speech tools, so it works with every agent, in Chrome, Edge and Safari. Unless the browser can recognise your language on this computer, it sends the audio to its speech service (Google for Chrome, Apple for Safari). Reading aloud needs an installed voice for the language.

## Add another agent

**Agents → Add**: give the command and its arguments. `{prompt}` is replaced by your message and `{model}` by the chosen model. Without `{prompt}`, the message is sent to the program's standard input. These CLIs don't remember earlier messages, so the chat so far is sent along each time.

## Security

The server only listens on this computer and refuses requests from other websites. It runs agents with your user's rights, so don't expose the port to a network.

## Development

`npm run dev:server` and `npm run dev:web` (http://127.0.0.1:5180), `npm test`, `npm run typecheck`. The API is described in `shared/types.ts`.
