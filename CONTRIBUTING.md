# Contributing

We welcome contributions to Obsidian AI Workspace.

## Development Setup

1. Install Node.js `24+` and `pnpm`.
2. Run `pnpm install`.
3. Run `pnpm run typecheck && pnpm run build`.
4. Run `pnpm test`.

## Guidelines

- Keep `main.ts` and UI components modular.
- Use public Obsidian APIs and CSS variables only.
- Never log tokens, secrets, or full environment variables.
- Never add `--dangerously-skip-permissions` or bypass provider permission prompts.
- Include unit tests for protocol mapping, persistence, and context filters.

## Code of Conduct

Follow the [Code of Conduct](CODE_OF_CONDUCT.md) in all project issues, pull requests, and discussions.
