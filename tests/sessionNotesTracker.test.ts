import { describe, expect, it } from "vitest";
import { extractModifiedVaultNotes, summarizeTouchedNotes } from "../src/context/SessionNotesTracker";
import { ChatMessage } from "../src/types/domain";

describe("SessionNotesTracker", () => {
  it("extracts only created, edited, and deleted Vault notes and excludes reads and external paths", () => {
    const vaultRoot = "/home/user/Vault";
    const messages: ChatMessage[] = [
      {
        id: "m1",
        conversationId: "c1",
        role: "assistant",
        text: "",
        createdAt: 1000,
        sequence: 1,
        toolCalls: [
          {
            id: "t-read",
            title: "Read note",
            kind: "read",
            status: "completed",
            locations: ["/home/user/Vault/00. Inbox/ReadOnly.md"]
          },
          {
            id: "t-ext",
            title: "Edit file",
            kind: "edit",
            status: "completed",
            locations: ["/home/user/Projects/app/index.ts"],
            diffText: "- a\n+ b"
          },
          {
            id: "t-obs",
            title: "Edit plugin config",
            kind: "edit",
            status: "completed",
            locations: ["/home/user/Vault/.obsidian/plugins/test/data.json"]
          },
          {
            id: "t-create",
            title: "Create note",
            kind: "create",
            status: "completed",
            locations: ["00. Inbox/New Note.md"]
          },
          {
            id: "t-edit",
            title: "Edit note",
            kind: "edit",
            status: "completed",
            locations: ["/home/user/Vault/01. Projects/Plan.md"],
            diffText: "--- 01. Projects/Plan.md\n- old\n+ new"
          },
          {
            id: "t-del",
            title: "Delete note",
            kind: "delete",
            status: "completed",
            locations: ["00. Inbox/Old.md"]
          }
        ]
      }
    ];

    const notes = extractModifiedVaultNotes(messages, vaultRoot, ".obsidian");
    expect(notes).toHaveLength(3);
    expect(notes.map((n) => [n.vaultPath, n.action])).toEqual([
      ["00. Inbox/New Note.md", "created"],
      ["01. Projects/Plan.md", "edited"],
      ["00. Inbox/Old.md", "deleted"]
    ]);
    expect(notes[1]?.diffText).toContain("+ new");
    expect(summarizeTouchedNotes(notes)).toEqual({
      fileCount: 3,
      totalAdded: 1,
      totalRemoved: 1
    });
  });

  it("counts added lines from rawInput Content for newly created notes without diffText", () => {
    const vaultRoot = "/home/user/Vault";
    const messages: ChatMessage[] = [
      {
        id: "m2",
        conversationId: "c1",
        role: "assistant",
        text: "",
        createdAt: 2000,
        sequence: 2,
        toolCalls: [
          {
            id: "t-write",
            title: "File 00. Inbox/Quick Recipes.md",
            kind: "edit",
            status: "completed",
            locations: ["/home/user/Vault/00. Inbox/Quick Recipes.md"],
            rawInput: JSON.stringify({
              Content: "---\ndate: 2026-12-05\n---\n\n## Simple Meals\n\n- Eggs\n",
              Path: "/home/user/Vault/00. Inbox/Quick Recipes.md"
            })
          }
        ]
      }
    ];

    const notes = extractModifiedVaultNotes(messages, vaultRoot, ".obsidian");
    expect(notes).toHaveLength(1);
    expect(notes[0]?.addedLines).toBe(7);
    expect(notes[0]?.removedLines).toBe(0);
  });

  it("merges vaultMutations from shell deletions during active turns", () => {
    const vaultRoot = "/home/user/Vault";
    const messages: ChatMessage[] = [
      {
        id: "m1",
        conversationId: "c1",
        role: "assistant",
        text: "",
        createdAt: 1000,
        sequence: 1,
        toolCalls: [
          {
            id: "t-write",
            title: "File 00. Inbox/Temp.md",
            kind: "edit",
            status: "completed",
            locations: ["/home/user/Vault/00. Inbox/Temp.md"],
            rawInput: JSON.stringify({ Content: "line1\nline2\nline3\n" })
          }
        ]
      },
      {
        id: "m2",
        conversationId: "c1",
        role: "assistant",
        text: "Deleted all inbox notes.",
        createdAt: 2000,
        sequence: 2,
        toolCalls: [
          {
            id: "t-rm",
            title: "rm -f 00. Inbox/*.md",
            kind: "execute",
            status: "completed"
          }
        ],
        vaultMutations: [
          { vaultPath: "00. Inbox/Temp.md", action: "deleted", timestamp: 2001 },
          { vaultPath: "00. Inbox/Existing.md", action: "deleted", timestamp: 2002 }
        ]
      }
    ];

    const notes = extractModifiedVaultNotes(messages, vaultRoot, ".obsidian");
    expect(notes).toHaveLength(2);
    expect(notes.find((n) => n.vaultPath === "00. Inbox/Temp.md")).toMatchObject({
      action: "deleted",
      addedLines: 3,
      removedLines: 3
    });
    expect(notes.find((n) => n.vaultPath === "00. Inbox/Existing.md")).toMatchObject({
      action: "deleted"
    });
  });

  it("fills missing line counts from vaultMutations when a provider tool call reports zero lines", () => {
    const vaultRoot = "/home/user/Vault";
    const messages: ChatMessage[] = [
      {
        id: "m1",
        conversationId: "c1",
        role: "assistant",
        text: "Created a note.",
        createdAt: 1000,
        sequence: 1,
        toolCalls: [
          {
            id: "t-opencode-write",
            title: "write",
            kind: "edit",
            status: "completed",
            locations: ["/home/user/Vault/00. Inbox/OpenCode Note.md"]
          }
        ],
        vaultMutations: [
          {
            vaultPath: "00. Inbox/OpenCode Note.md",
            action: "created",
            addedLines: 6,
            removedLines: 0,
            timestamp: 1050
          }
        ]
      }
    ];

    const notes = extractModifiedVaultNotes(messages, vaultRoot, ".obsidian");
    expect(notes).toEqual([
      {
        vaultPath: "00. Inbox/OpenCode Note.md",
        action: "created",
        diffText: undefined,
        addedLines: 6,
        removedLines: 0,
        lastUpdatedAt: 1050
      }
    ]);
  });
});
