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

## Where files go

- **No folder** (the start setting): the agent works in a private place, and what it makes is sent to you in the chat. Pictures are shown. A document or a single script comes as it is; several scripts or a project come as one zip. Each reply keeps its own version, so an earlier one can still be downloaded.
- **A folder you choose** for the chat: everything is saved there, and nothing is attached to the replies.

You choose when you start the chat, and can change it later with the folder button under the message box. The agent remembers the conversation, and works in the new folder from your next message. The private place is in `~/.agent-ui/workspaces` and is deleted with the chat. **Settings** in the sidebar lists these folders with their size, and can delete them while keeping the chat and the files sent in it. Hidden folders and installed packages (`node_modules`, Python environments) and build output are not sent. This works for agents that write files, such as Claude, Codex and Copilot; for Codex, the permission must not be "Read only".

## Files and images

Paste or drop them into the message box, or use the paperclip. Claude and Codex only. At most 10 at once and 25 MB per file. The agent gets a copy, kept in `~/.agent-ui` until you delete the chat; your original is not touched. Pictures are made smaller if they are over 2000 pixels wide or high.

Claude reads PDFs and text itself. For Word, Excel and other formats both agents use the programs on this computer, so Claude may ask to run a command.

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
