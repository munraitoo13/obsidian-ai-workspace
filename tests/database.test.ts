import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it } from "vitest";
import { ConversationRepository } from "../src/persistence/ConversationRepository";
import { WorkspaceDatabase } from "../src/persistence/Database";
import { DiagnosticsService } from "../src/services/DiagnosticsService";
import { Conversation } from "../src/types/domain";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});

describe("WorkspaceDatabase and ConversationRepository", () => {
  it("runs migrations, persists conversations/messages, and recovers from corrupt file", async () => {
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "oaiw-db-"));
    tempDirs.push(tmpDir);

    const dbPath = path.join(tmpDir, "workspace.sqlite");
    const wasmPath = path.resolve("node_modules/sql.js/dist/sql-wasm.wasm");
    const diag = new DiagnosticsService();

    const db1 = new WorkspaceDatabase(dbPath, wasmPath, diag);
    await db1.open();
    const repo1 = new ConversationRepository(db1);

    const conv: Conversation = {
      id: "conv-1",
      title: "Test Session",
      providerId: "antigravity",
      profileId: "default",
      createdAt: 1000,
      updatedAt: 2000,
      status: "completed",
      workingDirectory: "/tmp",
      agentSessionId: "sess-abc",
      archived: false
    };
    await repo1.saveConversation(conv);
    await repo1.saveMessage({
      id: "msg-1",
      conversationId: "conv-1",
      role: "user",
      text: "Hello SQLite",
      createdAt: 1001,
      sequence: 1
    });
    db1.close();

    // Reopen and verify persistence
    const db2 = new WorkspaceDatabase(dbPath, wasmPath, diag);
    await db2.open();
    const repo2 = new ConversationRepository(db2);
    const loaded = repo2.loadAll();
    expect(loaded.conversations).toHaveLength(1);
    expect(loaded.conversations[0]?.agentSessionId).toBe("sess-abc");
    expect(loaded.messagesByConv.get("conv-1")?.[0]?.text).toBe("Hello SQLite");
    db2.close();

    // Simulate corrupt DB file and verify graceful recovery
    await fs.promises.writeFile(dbPath, "not-a-valid-sqlite-file");
    const db3 = new WorkspaceDatabase(dbPath, wasmPath, diag);
    await db3.open();
    const repo3 = new ConversationRepository(db3);
    expect(repo3.loadAll().conversations).toHaveLength(0);
    expect(diag.getEntries().some((e) => e.level === "error")).toBe(true);
    db3.close();
  });
});
