import path from "path";
import { ChatMessage, ToolCallItem } from "../types/domain";

export type NoteMutationAction = "created" | "edited" | "deleted";

export interface TouchedVaultNote {
  vaultPath: string;
  action: NoteMutationAction;
  diffText?: string;
  lastUpdatedAt: number;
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

function normalizeVaultPath(rawPath: string, vaultRoot: string): string | null {
  const trimmed = rawPath.trim();
  if (!trimmed) return null;

  const resolvedRoot = path.resolve(vaultRoot);
  let rel: string;

  if (path.isAbsolute(trimmed)) {
    const resolvedCandidate = path.resolve(trimmed);
    rel = path.relative(resolvedRoot, resolvedCandidate);
  } else {
    const resolvedCandidate = path.resolve(resolvedRoot, trimmed);
    rel = path.relative(resolvedRoot, resolvedCandidate);
  }

  if (!rel || rel === "." || rel.startsWith("..") || path.isAbsolute(rel)) {
    return null;
  }

  const posix = rel.split(path.sep).join("/");
  if (posix === ".obsidian" || posix.startsWith(".obsidian/")) {
    return null;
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

export function extractModifiedVaultNotes(
  messages: ChatMessage[],
  vaultRoot: string
): TouchedVaultNote[] {
  const byPath = new Map<string, TouchedVaultNote>();

  for (const msg of messages) {
    if (!msg.toolCalls || msg.toolCalls.length === 0) continue;

    for (const tool of msg.toolCalls) {
      const action = classifyToolMutation(tool);
      if (!action) continue;

      const candidates = collectCandidatePaths(tool);
      for (const rawPath of candidates) {
        const vaultPath = normalizeVaultPath(rawPath, vaultRoot);
        if (!vaultPath) continue;

        const existing = byPath.get(vaultPath);
        if (!existing) {
          byPath.set(vaultPath, {
            vaultPath,
            action,
            diffText: tool.diffText,
            lastUpdatedAt: msg.createdAt
          });
        } else {
          existing.action =
            action === "deleted"
              ? "deleted"
              : existing.action === "created"
                ? "created"
                : action;
          if (tool.diffText) {
            existing.diffText = tool.diffText;
          }
          existing.lastUpdatedAt = Math.max(existing.lastUpdatedAt, msg.createdAt);
        }
      }
    }
  }

  return Array.from(byPath.values()).sort((a, b) => b.lastUpdatedAt - a.lastUpdatedAt);
}
