import { describe, expect, it } from "vitest";
import { computeRollbackPlan } from "../src/context/VaultRollback";
import { ChatMessage } from "../src/types/domain";

describe("VaultRollback", () => {
  it("keeps the earliest pre-turn snapshot per path across multiple undone turns", () => {
    const messages: ChatMessage[] = [
      {
        id: "a1",
        conversationId: "c1",
        role: "assistant",
        text: "",
        createdAt: 1000,
        sequence: 2,
        vaultSnapshots: [
          { vaultPath: "00. Inbox/Created.md", existedBefore: false },
          { vaultPath: "00. Inbox/Edited.md", existedBefore: true, previousContent: "v1" }
        ]
      },
      {
        id: "a2",
        conversationId: "c1",
        role: "assistant",
        text: "",
        createdAt: 2000,
        sequence: 4,
        vaultSnapshots: [
          { vaultPath: "00. Inbox/Created.md", existedBefore: true, previousContent: "created-content" },
          { vaultPath: "00. Inbox/Edited.md", existedBefore: true, previousContent: "v2" }
        ]
      }
    ];

    const plan = computeRollbackPlan(messages, "/home/user/Vault");
    expect(plan).toEqual([
      { vaultPath: "00. Inbox/Created.md", existedBefore: false },
      { vaultPath: "00. Inbox/Edited.md", existedBefore: true, previousContent: "v1" }
    ]);
  });

  it("falls back to created toolCalls when explicit vaultSnapshots are absent", () => {
    const messages: ChatMessage[] = [
      {
        id: "a1",
        conversationId: "c1",
        role: "assistant",
        text: "",
        createdAt: 1000,
        sequence: 2,
        toolCalls: [
          {
            id: "t1",
            title: "File 00. Inbox/Test.md",
            kind: "create",
            status: "completed",
            locations: ["/home/user/Vault/00. Inbox/Test.md"]
          }
        ]
      }
    ];

    const plan = computeRollbackPlan(messages, "/home/user/Vault");
    expect(plan).toEqual([{ vaultPath: "00. Inbox/Test.md", existedBefore: false }]);
  });
});
