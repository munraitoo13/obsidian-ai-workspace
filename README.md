# AI Workspace

AI Workspace is an open-source Obsidian plugin that connects Obsidian Desktop to local AI agents through the Agent Client Protocol (ACP).

## Scope and Platform Support

- **Verified platform:** Obsidian Desktop on Linux (`isDesktopOnly: true`).
- **Experimental platforms:** Obsidian Desktop on macOS and Windows (build and unit tests verified in CI; hardware `agy acp` verification pending).
- **Supported MVP provider:** Google Antigravity CLI (`agy acp`).
- **Unsupported platforms:** Mobile applications and cloud sync are out of scope.
- **Future providers:** OpenCode (`opencode acp`), Codex (`codex-acp`), and compliant ACP adapters remain modular future targets.

## Prerequisites

1. Install Obsidian Desktop `1.13.0` or newer on Linux, macOS, or Windows.
2. Install Google Antigravity CLI (`agy`).
3. Sign in once with `agy` or `agy acp --login`.

This plugin reuses your existing `agy` authentication. It does not call model APIs directly and does not ask for API keys.

## Installation

1. Clone this repository or copy `main.js`, `manifest.json`, and `styles.css` into `<Vault>/.obsidian/plugins/ai-workspace/`.
2. Build from source with `pnpm install && pnpm run build`.
3. Enable **AI Workspace** in Obsidian Community Plugins.
4. Click the bot ribbon icon or run the **Open AI Workspace** command.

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

- **Executable not found:** Set the absolute path from `which agy` (Linux or macOS) or `where agy` (Windows) in plugin Settings.
- **Authentication error:** Run `agy acp --login` in a terminal, then test the connection in Settings.
- **Session resume notice:** If Antigravity cannot resume an old session ID, the plugin preserves your local transcript and starts a new session on your next prompt.
- **Orphan processes:** The plugin terminates child `agy acp` processes gracefully on unload.

## License

MIT. See [LICENSE](./LICENSE).
