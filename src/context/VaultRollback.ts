import { ChatMessage, VaultSnapshotEntry } from "../types/domain";
import { extractModifiedVaultNotes } from "./SessionNotesTracker";

export function computeRollbackPlan(
  undoneMessages: ChatMessage[],
  vaultRoot: string
): VaultSnapshotEntry[] {
  const ordered = [...undoneMessages].sort((a, b) => a.sequence - b.sequence);
  const earliestByPath = new Map<string, VaultSnapshotEntry>();

  for (const msg of ordered) {
    if (msg.vaultSnapshots && msg.vaultSnapshots.length > 0) {
      for (const snap of msg.vaultSnapshots) {
        if (!earliestByPath.has(snap.vaultPath)) {
          earliestByPath.set(snap.vaultPath, { ...snap });
        }
      }
    }

    const touched = extractModifiedVaultNotes([msg], vaultRoot);
    for (const note of touched) {
      if (!earliestByPath.has(note.vaultPath) && note.action === "created") {
        earliestByPath.set(note.vaultPath, {
          vaultPath: note.vaultPath,
          existedBefore: false
        });
      }
    }
  }

  return Array.from(earliestByPath.values());
}
