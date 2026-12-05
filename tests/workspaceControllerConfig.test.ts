import { describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => ({ Notice: class {} }));

import { ProcessManager } from "../src/acp/ProcessManager";
import { ProviderRegistry } from "../src/providers/ProviderRegistry";
import { DiagnosticsService } from "../src/services/DiagnosticsService";
import { WorkspaceController } from "../src/services/WorkspaceController";
import { AcpConfigOption, AcpSessionResult } from "../src/types/acp";
import { DEFAULT_SETTINGS } from "../src/types/domain";
import { AgentConnection, AgentEventListener, AgentProvider } from "../src/types/provider";

function makeOptions(model = "gemini-4-neon", thought = "high", mode = "default"): AcpConfigOption[] {
  return [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: model,
      options: [
        { value: "gemini-4-neon", name: "Gemini 4 Neon" },
        { value: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" }
      ]
    },
    {
      id: "thought_level",
      name: "Thinking Level",
      category: "thought_level",
      type: "select",
      currentValue: thought,
      options: [
        { value: "low", name: "Low" },
        { value: "high", name: "High" }
      ]
    },
    {
      id: "mode",
      name: "Mode",
      category: "mode",
      type: "select",
      currentValue: mode,
      options: [
        { value: "default", name: "Default" },
        { value: "auto", name: "Auto" }
      ]
    }
  ];
}

describe("WorkspaceController config preservation after Undo", () => {
  it("keeps user-selected model and thought_level when resending after undo", async () => {
    const diag = new DiagnosticsService();
    const pm = new ProcessManager(diag);
    const registry = new ProviderRegistry();

    const sessionState = new Map<string, { model: string; thought: string; mode: string }>();
    let seq = 0;
    const listeners = new Set<AgentEventListener>();

    const setCalls: Array<[string, string]> = [];
    const mockConn: AgentConnection = {
      providerId: "antigravity",
      displayName: "Antigravity",
      initialize: async () => ({ protocolVersion: 1, agentCapabilities: {} }),
      getCapabilities: () => ({}),
      createSession: async (): Promise<AcpSessionResult> => {
        const sid = `sess-${++seq}`;
        sessionState.set(sid, { model: "gemini-4-neon", thought: "high", mode: "default" });
        return { sessionId: sid, configOptions: makeOptions() };
      },
      resumeSession: async (sid) => ({ sessionId: sid, configOptions: makeOptions() }),
      loadSession: async (sid) => ({ sessionId: sid, configOptions: makeOptions() }),
      forkSession: async (sid) => ({ sessionId: `${sid}-fork` }),
      setConfigOption: async (sid, cfgId, value) => {
        setCalls.push([cfgId, value]);
        const st = sessionState.get(sid) ?? { model: "gemini-4-neon", thought: "high", mode: "default" };
        if (cfgId === "model") st.model = value;
        if (cfgId === "thought_level") st.thought = value;
        if (cfgId === "mode") st.mode = value;
        sessionState.set(sid, st);
        const opts = makeOptions(st.model, st.thought, st.mode);
        for (const l of listeners) {
          l({
            type: "config_options",
            sessionId: sid,
            configOptions: opts
          });
        }
        return opts;
      },
      sendPrompt: async () => ({ stopReason: "end_turn" }),
      cancel: () => undefined,
      respondToPermission: () => undefined,
      closeSession: async () => undefined,
      onEvent: (l) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
      close: async () => undefined
    };

    const mockProvider: AgentProvider = {
      id: "antigravity",
      displayName: "Antigravity",
      detect: async () => ({ available: true, executablePath: "/usr/bin/agy" }),
      start: async () => mockConn
    };
    registry.register(mockProvider);

    const settings = { ...DEFAULT_SETTINGS };
    const observedModelsDuringSend: string[] = [];

    const controller = new WorkspaceController(registry, pm, diag, {
      getSettings: () => settings,
      getVaultRootPath: () => "/tmp",
      buildPromptBlocks: async (text) => [{ type: "text", text }],
      resolveSystemPromptAppend: async () => undefined,
      onStateChanged: () => {
        const active = controller.getActiveConversation();
        if (active) {
          const modelOpt = controller.getConfigOptions(active.id).find((o) => o.id === "model");
          if (modelOpt) observedModelsDuringSend.push(modelOpt.currentValue);
        }
      },
      onMessageUpdated: () => undefined
    });

    await controller.sendMessage("first prompt", []);
    const conv = controller.getActiveConversation()!;
    const firstUserMsg = controller.getMessages(conv.id)[0]!;

    await controller.undoToMessage(conv.id, firstUserMsg.id, false);
    await controller.setConfigOption("model", "gemini-4-hydrogen");
    await controller.setConfigOption("thought_level", "low");

    observedModelsDuringSend.length = 0;
    setCalls.length = 0;

    await controller.sendMessage("second prompt", []);

    expect(setCalls).toContainEqual(["model", "gemini-4-hydrogen"]);
    expect(setCalls).toContainEqual(["thought_level", "low"]);
    expect(conv.modelId).toBe("gemini-4-hydrogen");
    expect(conv.thoughtLevel).toBe("low");
    expect(observedModelsDuringSend).not.toContain("gemini-4-neon");
  });
});
