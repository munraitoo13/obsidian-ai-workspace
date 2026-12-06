import path from "path";
import { computeStatsFromRawInput } from "../acp/EventMapper";
import { ChatMessage, ToolCallItem } from "../types/domain";

export type NoteMutationAction = "created" | "edited" | "deleted";

export interface TouchedVaultNote {
  vaultPath: string;
  action: NoteMutationAction;
  diffText?: string;
  addedLines: number;
  removedLines: number;
  lastUpdatedAt: number;
}

export interface TouchedNotesSummary {
  fileCount: number;
  totalAdded: number;
  totalRemoved: number;
}

const MUTATING_KINDS = new Set(["edit", "write", "create", "delete", "move", "remove"]);
const READ_ONLY_TITLE_RE = /^(read|view|list|search|find|grep|glob|open|fetch)\b/i;
const MUTATING_TITLE_RE = /\b(create|write|edit|modify|update|replace|delete|remove|rename|move|save)\b/i;

function classifyToolMutation(tool: ToolCallItem): NoteMutationAction | null {
  const kind = tool.kind?.toLowerCase().trim() ?? "";
  const title = tool.title.trim();

  if (tool.diffText) {
    return /\bcreate\b/i.test(title) ? "created" : "edited";
  }

  if (kind && MUTATING_KINDS.has(kind)) {
    if (kind === "delete" || kind === "remove") return "deleted";
    if (kind === "create") return "created";
    return "edited";
  }

  if (READ_ONLY_TITLE_RE.test(title)) {
    return null;
  }

  if (MUTATING_TITLE_RE.test(title)) {
    if (/\b(delete|remove)\b/i.test(title)) return "deleted";
    if (/\bcreate\b/i.test(title)) return "created";
    return "edited";
  }

  return null;
}

function normalizeWindowsDrive(value: string): string {
  return value.replace(/^([a-z]):([\\/])/, (_, drive: string, sep: string) => `${drive.toUpperCase()}:${sep}`);
}

function normalizeVaultPath(
  rawPath: string,
  vaultRoot: string,
  configDir: string
): string | null {
  const trimmed = rawPath.trim();
  if (!trimmed) return null;

  const resolvedRoot = normalizeWindowsDrive(path.resolve(vaultRoot));
  const resolvedCandidate = normalizeWindowsDrive(
    path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(resolvedRoot, trimmed)
  );
  const rel = path.relative(resolvedRoot, resolvedCandidate);

  if (!rel || rel === "." || rel.startsWith("..") || path.isAbsolute(rel)) {
    return null;
  }

  const posix = rel.split(path.sep).join("/");
  const normalizedConfigDir = configDir.replace(/^\/+|\/+$/g, "");
  if (normalizedConfigDir) {
    const caseInsensitive = process.platform === "win32" || process.platform === "darwin";
    const left = caseInsensitive ? posix.toLowerCase() : posix;
    const right = caseInsensitive ? normalizedConfigDir.toLowerCase() : normalizedConfigDir;
    if (left === right || left.startsWith(`${right}/`)) {
      return null;
    }
  }

  return posix;
}

function collectCandidatePaths(tool: ToolCallItem): string[] {
  const paths: string[] = [];
  if (tool.locations && tool.locations.length > 0) {
    paths.push(...tool.locations);
  }
  if (paths.length === 0 && tool.diffText) {
    const match = tool.diffText.match(/^---\s+(.+)$/m);
    if (match?.[1]) {
      paths.push(match[1].trim());
    }
  }
  return paths;
}

function countFallbackDiffLines(diffText?: string): { added: number; removed: number } {
  if (!diffText) return { added: 0, removed: 0 };
  let added = 0;
  let removed = 0;
  for (const line of diffText.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) {
      added++;
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      removed++;
    }
  }
  return { added, removed };
}

export function extractModifiedVaultNotes(
  messages: ChatMessage[],
  vaultRoot: string,
  configDir = ""
): TouchedVaultNote[] {
  const byPath = new Map<string, TouchedVaultNote>();

  for (const msg of messages) {
    const msgToolPaths = new Set<string>();

    if (msg.toolCalls && msg.toolCalls.length > 0) {
      for (const tool of msg.toolCalls) {
        const action = classifyToolMutation(tool);
        if (!action) continue;

        let fallbackStats = { added: tool.addedLines ?? 0, removed: tool.removedLines ?? 0 };
        if (tool.addedLines === undefined && tool.removedLines === undefined) {
          const fromRaw = computeStatsFromRawInput(tool.rawInput);
          if (fromRaw) {
            fallbackStats = { added: fromRaw.addedLines, removed: fromRaw.removedLines };
          } else {
            fallbackStats = countFallbackDiffLines(tool.diffText);
          }
        }

        const candidates = collectCandidatePaths(tool);
        for (const rawPath of candidates) {
          const vaultPath = normalizeVaultPath(rawPath, vaultRoot, configDir);
          if (!vaultPath) continue;
          msgToolPaths.add(vaultPath);

          const existing = byPath.get(vaultPath);
          if (!existing) {
            byPath.set(vaultPath, {
              vaultPath,
              action,
              diffText: tool.diffText,
              addedLines: fallbackStats.added,
              removedLines: fallbackStats.removed,
              lastUpdatedAt: msg.createdAt
            });
          } else {
            existing.action =
              action === "deleted"
                ? "deleted"
                : existing.action === "created"
                  ? "created"
                  : action;
            existing.addedLines += fallbackStats.added;
            existing.removedLines += fallbackStats.removed;
            if (tool.diffText) {
              existing.diffText = tool.diffText;
            }
            existing.lastUpdatedAt = Math.max(existing.lastUpdatedAt, msg.createdAt);
          }
        }
      }
    }

    if (msg.vaultMutations && msg.vaultMutations.length > 0) {
      for (const mut of msg.vaultMutations) {
        const vaultPath = normalizeVaultPath(mut.vaultPath, vaultRoot, configDir);
        if (!vaultPath) continue;

        const existing = byPath.get(vaultPath);
        if (msgToolPaths.has(vaultPath)) {
          if (
            existing &&
            existing.addedLines === 0 &&
            existing.removedLines === 0 &&
            ((mut.addedLines ?? 0) > 0 || (mut.removedLines ?? 0) > 0)
          ) {
            if (mut.action === "created" && existing.action === "edited") {
              existing.action = "created";
            }
            existing.addedLines = mut.addedLines ?? 0;
            existing.removedLines = mut.removedLines ?? 0;
            existing.lastUpdatedAt = Math.max(existing.lastUpdatedAt, mut.timestamp);
          }
          continue;
        }

        if (!existing) {
          byPath.set(vaultPath, {
            vaultPath,
            action: mut.action,
            addedLines: mut.addedLines ?? 0,
            removedLines: mut.removedLines ?? 0,
            lastUpdatedAt: mut.timestamp
          });
        } else {
          if (mut.action === "deleted") {
            if (existing.action !== "deleted" && existing.addedLines > 0 && existing.removedLines === 0) {
              existing.removedLines += existing.addedLines;
            }
            existing.action = "deleted";
          }
          existing.addedLines += mut.addedLines ?? 0;
          existing.removedLines += mut.removedLines ?? 0;
          existing.lastUpdatedAt = Math.max(existing.lastUpdatedAt, mut.timestamp);
        }
      }
    }
  }

  return Array.from(byPath.values()).sort((a, b) => b.lastUpdatedAt - a.lastUpdatedAt);
}

export function summarizeTouchedNotes(notes: TouchedVaultNote[]): TouchedNotesSummary {
  let totalAdded = 0;
  let totalRemoved = 0;
  for (const note of notes) {
    totalAdded += note.addedLines;
    totalRemoved += note.removedLines;
  }
  return {
    fileCount: notes.length,
    totalAdded,
    totalRemoved
  };
}
