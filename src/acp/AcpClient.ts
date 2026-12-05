import {
  AcpAgentCapabilities,
  AcpConfigOption,
  AcpContentBlock,
  AcpInitializeResult,
  AcpPromptResult,
  AcpRequestPermissionParams,
  AcpSessionResult,
  AcpSessionUpdateParams
} from "../types/acp";
import { AgentConnection, AgentEventListener, SessionOptions } from "../types/provider";
import { DiagnosticsService } from "../services/DiagnosticsService";
import { mapPermissionRequest, mapSessionUpdate } from "./EventMapper";
import { JsonRpcTransport } from "./JsonRpcTransport";
import { ManagedProcess } from "./ProcessManager";

export class AcpClient implements AgentConnection {
  readonly providerId: string;
  readonly displayName: string;

  private readonly managed: ManagedProcess;
  private readonly transport: JsonRpcTransport;
  private readonly diagnostics: DiagnosticsService;
  private readonly listeners = new Set<AgentEventListener>();
  private capabilities: AcpAgentCapabilities | null = null;

  constructor(
    providerId: string,
    displayName: string,
    managed: ManagedProcess,
    diagnostics: DiagnosticsService
  ) {
    this.providerId = providerId;
    this.displayName = displayName;
    this.managed = managed;
    this.diagnostics = diagnostics;
    this.transport = new JsonRpcTransport(managed.child.stdin, managed.child.stdout);

    this.transport.setHandlers({
      onNotification: (method, params) => this.handleNotification(method, params),
      onIncomingRequest: (id, method, params) => this.handleIncomingRequest(id, method, params),
      onError: (err) => this.diagnostics.log("error", "AcpClient", err.message)
    });
  }

  async initialize(): Promise<AcpInitializeResult> {
    const result = await this.transport.request<AcpInitializeResult>("initialize", {
      protocolVersion: 1,
      clientInfo: {
        name: "obsidian-ai-workspace",
        version: "0.1.0"
      },
      clientCapabilities: {}
    });
    this.capabilities = result.agentCapabilities ?? {};
    this.diagnostics.log(
      "info",
      "AcpClient",
      `Initialized ${result.agentInfo?.name ?? this.displayName} ${result.agentInfo?.version ?? ""}`.trim()
    );
    return result;
  }

  getCapabilities(): AcpAgentCapabilities | null {
    return this.capabilities;
  }

  async createSession(options: SessionOptions): Promise<AcpSessionResult> {
    const params: Record<string, unknown> = {
      cwd: options.cwd,
      mcpServers: []
    };
    if (options.additionalDirectories && options.additionalDirectories.length > 0 && this.capabilities?.sessionCapabilities?.additionalDirectories) {
      params["additionalDirectories"] = options.additionalDirectories;
    }
    if (options.systemPromptAppend && this.capabilities?._meta?.antigravity?.systemPrompt?.append) {
      params["_meta"] = {
        antigravity: {
          systemPrompt: {
            append: options.systemPromptAppend
          }
        }
      };
    }
    return this.transport.request<AcpSessionResult>("session/new", params);
  }

  async resumeSession(sessionId: string, cwd: string): Promise<AcpSessionResult> {
    if (this.capabilities?.sessionCapabilities?.resume) {
      return this.transport.request<AcpSessionResult>("session/resume", {
        sessionId,
        cwd,
        mcpServers: []
      });
    }
    return this.loadSession(sessionId, cwd);
  }

  async loadSession(sessionId: string, cwd: string): Promise<AcpSessionResult> {
    if (!this.capabilities?.loadSession && !this.capabilities?.sessionCapabilities?.load) {
      throw new Error("Agent does not advertise session/load capability.");
    }
    return this.transport.request<AcpSessionResult>("session/load", {
      sessionId,
      cwd,
      mcpServers: []
    });
  }

  async forkSession(sessionId: string, cwd: string): Promise<AcpSessionResult> {
    if (!this.capabilities?.sessionCapabilities?.fork) {
      throw new Error("Agent does not advertise session/fork capability.");
    }
    return this.transport.request<AcpSessionResult>("session/fork", {
      sessionId,
      cwd,
      mcpServers: []
    });
  }

  async setConfigOption(sessionId: string, configId: string, value: string): Promise<AcpConfigOption[]> {
    const res = await this.transport.request<{ configOptions?: AcpConfigOption[] }>(
      "session/set_config_option",
      {
        sessionId,
        configId,
        value
      }
    );
    return res.configOptions ?? [];
  }

  async sendPrompt(sessionId: string, prompt: AcpContentBlock[]): Promise<AcpPromptResult> {
    return this.transport.request<AcpPromptResult>("session/prompt", {
      sessionId,
      prompt
    });
  }

  cancel(sessionId: string): void {
    this.transport.notify("session/cancel", { sessionId });
  }

  respondToPermission(requestId: string | number, optionId: string | null): void {
    if (optionId) {
      this.transport.respond(requestId, {
        outcome: {
          outcome: "selected",
          optionId
        }
      });
    } else {
      this.transport.respond(requestId, {
        outcome: {
          outcome: "cancelled"
        }
      });
    }
  }

  async closeSession(sessionId: string): Promise<void> {
    if (!this.capabilities?.sessionCapabilities?.close) return;
    try {
      await this.transport.request("session/close", { sessionId });
    } catch {
      // Ignore errors if process is already shutting down.
    }
  }

  onEvent(listener: AgentEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async close(): Promise<void> {
    this.transport.close();
    await this.managed.stop();
  }

  private handleNotification(method: string, params: unknown): void {
    if (method !== "session/update") return;
    const mapped = mapSessionUpdate(params as AcpSessionUpdateParams);
    if (!mapped) return;
    for (const listener of this.listeners) {
      listener(mapped);
    }
  }

  private handleIncomingRequest(id: number | string, method: string, params: unknown): void {
    if (method === "session/request_permission") {
      const mapped = mapPermissionRequest(id, params as AcpRequestPermissionParams);
      for (const listener of this.listeners) {
        listener(mapped);
      }
      return;
    }

    this.diagnostics.log("warn", "AcpClient", `Unhandled incoming request method: ${method}`);
    this.transport.respondError(id, {
      code: -32601,
      message: `Method not implemented by client: ${method}`
    });
  }
}
