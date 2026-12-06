# AI Workspace

AI Workspace is an open-source Obsidian plugin that connects Obsidian Desktop to local AI agents through the Agent Client Protocol (ACP).

![AI Workspace preview](https://raw.githubusercontent.com/munraitoo13/obsidian-ai-workspace/main/assets/workspace-preview.png)

## Scope and Platform Support

- **Verified platforms:** Obsidian Desktop on Linux and Windows (`isDesktopOnly: true`; Windows verified with `agy acp`).
- **Experimental platform:** Obsidian Desktop on macOS (build and unit tests verified in CI; hardware CLI verification pending).
- **Supported ACP providers (only locally detected providers appear in the composer):**
  - **Antigravity:** `agy acp`
  - **Claude Code:** `claude-agent-acp` (local binary or default `npx` fallback when `claude` is installed)
  - **Codex:** `codex-acp` (local binary or default `npx` fallback when `codex` is installed)
  - **OpenCode:** `opencode acp`
  - **Custom ACP:** Any compliant local ACP executable and arguments configured in Settings
- **Unsupported platforms:** Mobile applications and cloud sync are out of scope.

## Prerequisites

1. Install Obsidian Desktop `1.13.0` or newer on Linux, macOS, or Windows.
2. Install at least one supported ACP agent CLI or adapter:
   - Antigravity CLI (`agy`)
   - Claude Code ACP (`npm i -g @agentclientprotocol/claude-agent-acp` or enable `npx` fallback in Settings)
   - Codex ACP (`npm i -g @agentclientprotocol/codex-acp` or enable `npx` fallback in Settings)
   - OpenCode (`opencode`)
3. Sign in to your chosen CLI once in a terminal.

This plugin reuses your existing local CLI authentication. It does not call model APIs directly and does not ask for API keys.

## Installation

### From Obsidian Community Plugins
1. Open **Settings** -> **Community plugins** -> **Browse** in Obsidian Desktop.
2. Search for **AI Workspace**.
3. Click **Install**, then click **Enable**.
4. Click the bot ribbon icon or run the **Open workspace** command.

### From Source
1. Clone this repository into `<Vault>/.obsidian/plugins/ai-workspace/`.
2. Run `pnpm install && pnpm run build`.
3. Enable **AI Workspace** in Obsidian Community Plugins.

## Features

- **Left sidebar navigation:** Create, search, rename, archive, export, or delete conversations.
- **Reusable chat workspace:** Keep one main workspace view for active conversations.
- **ACP streaming and tools:** View streamed responses, syntax-highlighted code blocks, and expandable tool cards.
- **Explicit permissions:** Review and approve or reject provider permission requests directly in chat.
- **Vault context and exclusions:** Reference notes with `@` and select excluded folders in Settings.
- **Attachments:** Attach images or text files, or paste clipboard images.
- **Modified notes tracking:** Track created, edited, and deleted Vault notes from both ACP file tools and active-turn Obsidian Vault events (catching shell commands such as `rm` or `mv`; manual edits made in Obsidian during an active turn also appear in that turn's list).
- **Undo to this point:** Revert chat history and optionally revert Markdown note changes inside the Vault from pre-turn snapshots. Undo does not revert files outside the Vault, binary files, or external terminal side effects.
- **Local persistence:** Store conversations and messages in `<Vault>/.obsidian/plugins/ai-workspace/data/workspace.sqlite`.

## Security and Exclusion Caveats

- Exclusion patterns filter automatic context discovery and `@` suggestions only.
- Exclusion patterns do not restrict terminal commands or OS filesystem access.
- Real access boundaries depend on OS permissions and the agent runtime.
- Setting autonomy to **Autonomous** maps to Antigravity `auto` mode, but mandatory provider permission prompts still appear.

## Troubleshooting

- **Executable not found:** Set the absolute path from `which <binary>` (Linux or macOS) or `where <binary>` (Windows) in plugin Settings.
- **Authentication error:** Sign in again through your provider CLI in a terminal, then test the connection in Settings.
- **Session resume notice:** If Antigravity cannot resume an old session ID, the plugin preserves your local transcript and starts a new session on your next prompt.
- **Orphan processes:** The plugin terminates child `agy acp` processes gracefully on unload.

## License

MIT. See [LICENSE](./LICENSE).
