import { describe, expect, it } from "vitest";
import { ProcessManager } from "../src/acp/ProcessManager";
import { AntigravityProvider } from "../src/providers/AntigravityProvider";
import { DiagnosticsService } from "../src/services/DiagnosticsService";

describe("Antigravity ACP Integration", () => {
  it("initializes, runs concurrent sessions, resumes across processes, and shuts down cleanly", async () => {
    const diagnostics = new DiagnosticsService();
    const processManager = new ProcessManager(diagnostics);
    const provider = new AntigravityProvider(processManager, diagnostics);

    const availability = await provider.detect();
    if (!availability.available || !availability.executablePath) {
      return;
    }

    // Process 1: create session, change model, and send a prompt with a code word
    const conn1 = await provider.start({
      id: "test-1",
      providerId: "antigravity",
      displayName: "Antigravity",
      executablePath: availability.executablePath,
      args: ["acp"],
      workingDirectory: "/tmp"
    });

    let savedSessionId = "";
    try {
      const init = await conn1.initialize();
      expect(init.protocolVersion).toBe(1);
      expect(init.agentInfo?.name).toContain("Antigravity");

      const s1 = await conn1.createSession({ cwd: "/tmp" });
      const s2 = await conn1.createSession({ cwd: "/tmp" });
      expect(s1.sessionId).not.toBe(s2.sessionId);
      savedSessionId = s1.sessionId;

      const updatedMode = await conn1.setConfigOption(s1.sessionId, "mode", "auto");
      expect(updatedMode.find((o) => o.id === "mode")?.currentValue).toBe("auto");

      const updatedModel = await conn1.setConfigOption(s1.sessionId, "model", "gemini-4-hydrogen");
      expect(updatedModel.find((o) => o.id === "model")?.currentValue).toBe("gemini-4-hydrogen");

      const promptRes = await conn1.sendPrompt(s1.sessionId, [
        { type: "text", text: "Remember the code word: NEBULA-42. Reply with only OK." }
      ]);
      expect(promptRes.stopReason).toBe("end_turn");

      const forked = await conn1.forkSession(s1.sessionId, "/tmp");
      expect(forked.sessionId).toBeTruthy();
      expect(forked.sessionId).not.toBe(s1.sessionId);
    } finally {
      await conn1.close();
    }

    // Process 2: resume the session across a fresh agy acp process and verify context + model
    const conn2 = await provider.start({
      id: "test-2",
      providerId: "antigravity",
      displayName: "Antigravity",
      executablePath: availability.executablePath,
      args: ["acp"],
      workingDirectory: "/tmp"
    });

    try {
      await conn2.initialize();
      const resumed = await conn2.resumeSession(savedSessionId, "/tmp");
      expect(resumed.sessionId).toBe(savedSessionId);

      const restoredModel = await conn2.setConfigOption(savedSessionId, "model", "gemini-4-hydrogen");
      expect(restoredModel.find((o) => o.id === "model")?.currentValue).toBe("gemini-4-hydrogen");

      const chunks: string[] = [];
      const unsub = conn2.onEvent((ev) => {
        if (ev.type === "message_chunk" && ev.sessionId === savedSessionId) {
          chunks.push(ev.text);
        }
      });
      const followUp = await conn2.sendPrompt(savedSessionId, [
        { type: "text", text: "What was the code word I told you earlier?" }
      ]);
      unsub();

      expect(followUp.stopReason).toBe("end_turn");
      expect(chunks.join("")).toContain("NEBULA-42");
    } finally {
      await conn2.close();
      await processManager.stopAll();
      expect(processManager.getActiveCount()).toBe(0);
    }
  }, 45000);
});
