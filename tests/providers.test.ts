import { describe, expect, it, vi } from "vitest";
import { ProcessManager } from "../src/acp/ProcessManager";
import {
  BUILT_IN_PROVIDER_DESCRIPTORS,
  GenericAcpProvider,
  createBuiltInProviders
} from "../src/providers/GenericAcpProvider";
import { ProviderRegistry } from "../src/providers/ProviderRegistry";
import { DiagnosticsService } from "../src/services/DiagnosticsService";
import {
  WorkspaceController,
  extractSessionConfigOptions
} from "../src/services/WorkspaceController";
import { DEFAULT_SETTINGS } from "../src/types/domain";
import { AgentConnection, AgentProvider } from "../src/types/provider";

vi.mock("obsidian", () => ({
  Notice: class {}
}));

describe("Multi-provider ACP support", () => {
  it("registers all five built-in providers", () => {
    const diag = new DiagnosticsService();
    const pm = new ProcessManager(diag);
    const providers = createBuiltInProviders(pm, diag);
    expect(providers.map((p) => p.id)).toEqual([
      "antigravity",
      "claude-code",
      "codex",
      "opencode",
      "custom"
    ]);
  });

  it("uses opt-in npx fallback only when enabled for adapter providers", async () => {
    const diag = new DiagnosticsService();
    const pm = new ProcessManager(diag);
    vi.spyOn(pm, "resolveExecutable").mockImplementation(async (bin) => {
      if (bin === "npx") return "/usr/bin/npx";
      return null;
    });

    const claudeDesc = BUILT_IN_PROVIDER_DESCRIPTORS.find((d) => d.id === "claude-code")!;
    const claude = new GenericAcpProvider(claudeDesc, pm, diag);

    const disabled = await claude.detect("", false);
    expect(disabled.available).toBe(false);
    expect(disabled.reason).toContain("npx");

    const enabled = await claude.detect("", true);
    expect(enabled.available).toBe(true);
    expect(enabled.executablePath).toBe("/usr/bin/npx");
    expect(enabled.version).toContain("@agentclientprotocol/claude-agent-acp");
  });

  it("synthesizes model and mode config options when configOptions is absent", () => {
    const opts = extractSessionConfigOptions({
      sessionId: "s1",
      models: {
        currentModelId: "sonnet-4",
        availableModels: [
          { modelId: "sonnet-4", name: "Claude Sonnet 4" },
          { modelId: "opus-4", name: "Claude Opus 4" }
        ]
      },
      modes: {
        currentModeId: "default",
        availableModes: [
          { id: "default", name: "Default" },
          { id: "plan", name: "Plan" }
        ]
      }
    });

    expect(opts).toHaveLength(2);
    expect(opts[0]?.id).toBe("model");
    expect(opts[0]?.currentValue).toBe("sonnet-4");
    expect(opts[1]?.id).toBe("mode");
    expect(opts[1]?.currentValue).toBe("default");
  });

  it("gates fork capability per provider from initialize agentCapabilities", async () => {
    const diag = new DiagnosticsService();
    const pm = new ProcessManager(diag);
    const registry = new ProviderRegistry();

    const makeStubProvider = (id: string, displayName: string, supportsFork: boolean): AgentProvider => ({
      id,
      displayName,
      detect: async () => ({ available: true, executablePath: `/usr/bin/${id}` }),
      start: async () => {
        const conn: AgentConnection = {
          providerId: id,
          displayName,
          initialize: async () => ({
            protocolVersion: 1,
            agentCapabilities: supportsFork ? { sessionCapabilities: { fork: {} } } : {}
          }),
          getCapabilities: () => (supportsFork ? { sessionCapabilities: { fork: {} } } : {}),
          createSession: async () => ({ sessionId: `${id}-sess-1`, configOptions: [] }),
          resumeSession: async () => ({ sessionId: `${id}-sess-1` }),
          loadSession: async () => ({ sessionId: `${id}-sess-1` }),
          forkSession: async () => ({ sessionId: `${id}-sess-2` }),
          setConfigOption: async () => [],
          sendPrompt: async () => ({ stopReason: "end_turn" }),
          cancel: () => undefined,
          respondToPermission: () => undefined,
          closeSession: async () => undefined,
          onEvent: () => () => undefined,
          close: async () => undefined
        };
        return conn;
      }
    });

    registry.register(makeStubProvider("antigravity", "Antigravity", true));
    registry.register(makeStubProvider("opencode", "OpenCode", false));

    const controller = new WorkspaceController(registry, pm, diag, {
      getSettings: () => ({ ...DEFAULT_SETTINGS }),
      getVaultRootPath: () => "/tmp/vault",
      buildPromptBlocks: async (text) => [{ type: "text", text }],
      resolveSystemPromptAppend: async () => undefined,
      onStateChanged: () => undefined,
      onMessageUpdated: () => undefined
    });

    controller.setDraftProvider("opencode");
    expect(controller.getActiveProviderId()).toBe("opencode");
    await controller.sendMessage("hello", []);
    expect(controller.supportsFork()).toBe(false);
    await controller.closeAll();
  });

  it("emits onMessageUpdated immediately when a provider fails to start", async () => {
    const diag = new DiagnosticsService();
    const pm = new ProcessManager(diag);
    const registry = new ProviderRegistry();
    const updatedMessages: Array<{ id: string; errorText?: string }> = [];

    registry.register({
      id: "codex",
      displayName: "Codex",
      detect: async () => ({ available: false, reason: "missing" }),
      start: async () => {
        throw new Error("Could not locate codex-acp.");
      }
    });

    const controller = new WorkspaceController(registry, pm, diag, {
      getSettings: () => ({ ...DEFAULT_SETTINGS }),
      getVaultRootPath: () => "/tmp/vault",
      buildPromptBlocks: async (text) => [{ type: "text", text }],
      resolveSystemPromptAppend: async () => undefined,
      onStateChanged: () => undefined,
      onMessageUpdated: (_convId, msg) => {
        updatedMessages.push({ id: msg.id, errorText: msg.errorText });
      }
    });

    controller.setDraftProvider("codex");
    await controller.sendMessage("hello", []);
    expect(updatedMessages.some((m) => m.errorText?.includes("Could not locate codex-acp."))).toBe(true);
  });

  it("prefetches options on draft provider switch and refreshes on draft model change", async () => {
    const diag = new DiagnosticsService();
    const pm = new ProcessManager(diag);
    const registry = new ProviderRegistry();
    let emitEvent: ((ev: any) => void) | null = null;
    let probeCount = 0;

    const conn: AgentConnection = {
      providerId: "claude-code",
      displayName: "Claude Code",
      initialize: async () => ({ protocolVersion: 1, agentCapabilities: {} }),
      getCapabilities: () => ({}),
      createSession: async () => {
        probeCount++;
        if (probeCount === 1) {
          setTimeout(() => {
            emitEvent?.({
              type: "config_options",
              sessionId: "probe-1",
              configOptions: [
                {
                  id: "model",
                  name: "Model",
                  category: "model",
                  currentValue: "sonnet",
                  options: [
                    { value: "sonnet", name: "Sonnet" },
                    { value: "opus", name: "Opus" }
                  ]
                }
              ]
            });
          }, 10);
        }
        return { sessionId: `probe-${probeCount}` };
      },
      resumeSession: async () => ({ sessionId: "probe-1" }),
      loadSession: async () => ({ sessionId: "probe-1" }),
      forkSession: async () => ({ sessionId: "probe-2" }),
      setConfigOption: async (_sid, cfgId, val) => {
        if (cfgId === "model" && val === "opus") {
          return [
            {
              id: "model",
              name: "Model",
              category: "model",
              type: "select",
              currentValue: "opus",
              options: [
                { value: "sonnet", name: "Sonnet" },
                { value: "opus", name: "Opus" }
              ]
            },
            {
              id: "thought_level",
              name: "Thinking",
              category: "thought_level",
              type: "select",
              currentValue: "high",
              options: [
                { value: "low", name: "Low" },
                { value: "high", name: "High" }
              ]
            }
          ];
        }
        return [];
      },
      sendPrompt: async () => ({ stopReason: "end_turn" }),
      cancel: () => undefined,
      respondToPermission: () => undefined,
      closeSession: async () => undefined,
      onEvent: (listener) => {
        emitEvent = listener;
        return () => {
          emitEvent = null;
        };
      },
      close: async () => undefined
    };

    registry.register({
      id: "claude-code",
      displayName: "Claude Code",
      detect: async () => ({ available: true, executablePath: "/usr/bin/claude-agent-acp" }),
      start: async () => conn
    });

    const controller = new WorkspaceController(registry, pm, diag, {
      getSettings: () => ({ ...DEFAULT_SETTINGS }),
      getVaultRootPath: () => "/tmp/vault",
      buildPromptBlocks: async (text) => [{ type: "text", text }],
      resolveSystemPromptAppend: async () => undefined,
      onStateChanged: () => undefined,
      onMessageUpdated: () => undefined
    });

    controller.setDraftProvider("claude-code");
    await new Promise((r) => setTimeout(r, 80));
    expect(controller.getConfigOptions(null).map((o) => o.id)).toEqual(["model"]);

    await controller.setConfigOption("model", "opus");
    await new Promise((r) => setTimeout(r, 50));
    expect(controller.getConfigOptions(null).map((o) => o.id)).toEqual(["model", "thought_level"]);
    await controller.closeAll();
  });

  it("initializes live opencode acp when installed", async () => {
    const diag = new DiagnosticsService();
    const pm = new ProcessManager(diag);
    const openCodeDesc = BUILT_IN_PROVIDER_DESCRIPTORS.find((d) => d.id === "opencode")!;
    const provider = new GenericAcpProvider(openCodeDesc, pm, diag);

    const avail = await provider.detect();
    if (!avail.available || !avail.executablePath) {
      return;
    }

    const conn = await provider.start({
      id: "test-opencode",
      providerId: "opencode",
      displayName: "OpenCode",
      executablePath: avail.executablePath,
      args: ["acp"],
      workingDirectory: "/tmp"
    });
    try {
      const init = await conn.initialize();
      expect(init.protocolVersion).toBe(1);
      const session = await conn.createSession({ cwd: "/tmp" });
      expect(session.sessionId).toBeTruthy();
    } finally {
      await conn.close();
      await pm.stopAll();
    }
  }, 20000);
});
