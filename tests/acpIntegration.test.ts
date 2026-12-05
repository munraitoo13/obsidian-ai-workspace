import { describe, expect, it } from "vitest";
import { ProcessManager } from "../src/acp/ProcessManager";
import { AntigravityProvider } from "../src/providers/AntigravityProvider";
import { DiagnosticsService } from "../src/services/DiagnosticsService";

describe("Antigravity ACP Integration", () => {
  it("initializes, runs concurrent sessions, resumes, and shuts down cleanly", async () => {
    const diagnostics = new DiagnosticsService();
    const processManager = new ProcessManager(diagnostics);
    const provider = new AntigravityProvider(processManager, diagnostics);

    const availability = await provider.detect();
    if (!availability.available || !availability.executablePath) {
      // Skip cleanly on CI machines without agy installed
      return;
    }

    const conn = await provider.start({
      id: "test",
      providerId: "antigravity",
      displayName: "Antigravity",
      executablePath: availability.executablePath,
      args: ["acp"],
      workingDirectory: "/tmp"
    });

    try {
      const init = await conn.initialize();
      expect(init.protocolVersion).toBe(1);
      expect(init.agentInfo?.name).toContain("Antigravity");

      const s1 = await conn.createSession({ cwd: "/tmp" });
      const s2 = await conn.createSession({ cwd: "/tmp" });
      expect(s1.sessionId).not.toBe(s2.sessionId);

      const updated = await conn.setConfigOption(s1.sessionId, "mode", "auto");
      const modeOpt = updated.find((o) => o.id === "mode");
      expect(modeOpt?.currentValue).toBe("auto");

      const chunks: string[] = [];
      const unsub = conn.onEvent((ev) => {
        if (ev.type === "message_chunk" && ev.sessionId === s1.sessionId) {
          chunks.push(ev.text);
        }
      });

      const promptRes = await conn.sendPrompt(s1.sessionId, [
        { type: "text", text: "Reply with only the word OK." }
      ]);
      unsub();

      expect(promptRes.stopReason).toBe("end_turn");
      expect(chunks.join("").trim()).toContain("OK");

      const loaded = await conn.loadSession(s1.sessionId, "/tmp");
      expect(loaded.sessionId).toBe(s1.sessionId);
    } finally {
      await conn.close();
      await processManager.stopAll();
      expect(processManager.getActiveCount()).toBe(0);
    }
  }, 30000);
});
