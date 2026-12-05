import { Notice } from "obsidian";
import { MappedAgentEvent } from "../acp/EventMapper";
import { ProcessManager } from "../acp/ProcessManager";
import { ConversationRepository } from "../persistence/ConversationRepository";
import { ProviderRegistry } from "../providers/ProviderRegistry";
import { AcpContentBlock } from "../types/acp";
import {
  AttachmentRecord,
  AutonomyMode,
  ChatMessage,
  Conversation,
  PluginSettings,
  SessionConfigOption,
  SlashCommandItem
} from "../types/domain";
import { AgentConnection } from "../types/provider";
import { DiagnosticsService } from "./DiagnosticsService";

export function autonomyToAcpMode(mode: AutonomyMode): string {
  switch (mode) {
    case "autonomous":
      return "auto";
    case "assisted":
      return "accept-edits";
    case "approval":
      return "default";
    case "plan":
      return "plan";
  }
}

export interface WorkspaceControllerHost {
  getSettings: () => PluginSettings;
  getVaultRootPath: () => string;
  buildPromptBlocks: (text: string, attachments: AttachmentRecord[]) => Promise<AcpContentBlock[]>;
  resolveSystemPromptAppend: (cwd: string) => Promise<string | undefined>;
  onStateChanged: () => void;
  onMessageUpdated: (conversationId: string, message: ChatMessage) => void;
}

export class WorkspaceController {
  private readonly registry: ProviderRegistry;
  private readonly processManager: ProcessManager;
  private readonly diagnostics: DiagnosticsService;
  private readonly host: WorkspaceControllerHost;
  private readonly repository: ConversationRepository | null;

  private conversations: Conversation[] = [];
  private messagesByConv = new Map<string, ChatMessage[]>();
  private configOptionsByConv = new Map<string, SessionConfigOption[]>();
  private slashCommandsByConv = new Map<string, SlashCommandItem[]>();
  private sessionToConvId = new Map<string, string>();
  private activeConversationId: string | null = null;
  private connection: AgentConnection | null = null;
  private unsubEvents: (() => void) | null = null;
  private connectingPromise: Promise<AgentConnection> | null = null;

  constructor(
    registry: ProviderRegistry,
    processManager: ProcessManager,
    diagnostics: DiagnosticsService,
    host: WorkspaceControllerHost,
    repository: ConversationRepository | null = null
  ) {
    this.registry = registry;
    this.processManager = processManager;
    this.diagnostics = diagnostics;
    this.host = host;
    this.repository = repository;
  }

  getConversations(): Conversation[] {
    return this.conversations;
  }

  setConversations(conversations: Conversation[], messagesByConv: Map<string, ChatMessage[]>): void {
    this.conversations = conversations;
    this.messagesByConv = messagesByConv;
    this.host.onStateChanged();
  }

  getActiveConversationId(): string | null {
    return this.activeConversationId;
  }

  getActiveConversation(): Conversation | null {
    return this.conversations.find((c) => c.id === this.activeConversationId) ?? null;
  }

  getMessages(conversationId: string): ChatMessage[] {
    return this.messagesByConv.get(conversationId) ?? [];
  }

  getConfigOptions(conversationId: string): SessionConfigOption[] {
    return this.configOptionsByConv.get(conversationId) ?? [];
  }

  getSlashCommands(conversationId?: string | null): SlashCommandItem[] {
    if (!conversationId) return [];
    return this.slashCommandsByConv.get(conversationId) ?? [];
  }

  startNewConversation(): void {
    this.activeConversationId = null;
    this.host.onStateChanged();
  }

  async selectConversation(conversationId: string): Promise<void> {
    this.activeConversationId = conversationId;
    const conv = this.getActiveConversation();
    if (conv && conv.agentSessionId && !this.sessionToConvId.has(conv.agentSessionId)) {
      await this.tryResumeSession(conv);
    }
    this.host.onStateChanged();
  }

  renameConversation(conversationId: string, newTitle: string): void {
    const conv = this.conversations.find((c) => c.id === conversationId);
    if (!conv) return;
    conv.title = newTitle;
    conv.updatedAt = Date.now();
    void this.repository?.saveConversation(conv);
    this.host.onStateChanged();
  }

  archiveConversation(conversationId: string): void {
    const conv = this.conversations.find((c) => c.id === conversationId);
    if (!conv) return;
    conv.archived = !conv.archived;
    conv.updatedAt = Date.now();
    void this.repository?.saveConversation(conv);
    this.host.onStateChanged();
  }

  deleteConversation(conversationId: string): void {
    const conv = this.conversations.find((c) => c.id === conversationId);
    if (conv?.agentSessionId && this.connection) {
      void this.connection.closeSession(conv.agentSessionId);
      this.sessionToConvId.delete(conv.agentSessionId);
    }
    this.conversations = this.conversations.filter((c) => c.id !== conversationId);
    this.messagesByConv.delete(conversationId);
    this.configOptionsByConv.delete(conversationId);
    this.slashCommandsByConv.delete(conversationId);
    if (this.activeConversationId === conversationId) {
      this.activeConversationId = null;
    }
    void this.repository?.deleteConversation(conversationId);
    this.host.onStateChanged();
  }

  async detectAndTestConnection(): Promise<{ ok: boolean; summary: string }> {
    const provider = this.registry.get("antigravity");
    if (!provider) {
      return { ok: false, summary: "Antigravity provider is not registered." };
    }

    const settings = this.host.getSettings();
    const availability = await provider.detect(settings.antigravityPath);
    if (!availability.available || !availability.executablePath) {
      return {
        ok: false,
        summary: availability.reason ?? "Antigravity executable not found."
      };
    }

    try {
      const conn = await provider.start({
        id: "default",
        providerId: "antigravity",
        displayName: "Antigravity",
        executablePath: availability.executablePath,
        args: settings.antigravityArgs,
        workingDirectory: settings.defaultWorkingDirectory || this.host.getVaultRootPath()
      });
      const init = await conn.initialize();
      await conn.close();
      return {
        ok: true,
        summary: `Connected: ${init.agentInfo?.name ?? "Antigravity"} ${init.agentInfo?.version ?? ""} (${availability.executablePath})`
      };
    } catch (err) {
      this.diagnostics.log("error", "TestConnection", String(err));
      return { ok: false, summary: `ACP initialization failed: ${String(err)}` };
    }
  }

  async sendMessage(text: string, attachments: AttachmentRecord[]): Promise<void> {
    const settings = this.host.getSettings();
    const workingDir = settings.defaultWorkingDirectory || this.host.getVaultRootPath();
    const now = Date.now();

    let conv = this.getActiveConversation();
    if (!conv) {
      const id = `conv-${now}-${Math.random().toString(36).slice(2, 7)}`;
      conv = {
        id,
        title: text ? text.slice(0, 48) : attachments[0]?.name ?? "New conversation",
        providerId: "antigravity",
        profileId: "default",
        createdAt: now,
        updatedAt: now,
        status: "connecting",
        workingDirectory: workingDir,
        archived: false
      };
      this.conversations.unshift(conv);
      this.messagesByConv.set(id, []);
      this.activeConversationId = id;
    }

    const convMessages = this.messagesByConv.get(conv.id) ?? [];
    const userMsg: ChatMessage = {
      id: `msg-${now}-u`,
      conversationId: conv.id,
      role: "user",
      text,
      createdAt: now,
      sequence: convMessages.length + 1,
      attachments: attachments.length > 0 ? attachments : undefined
    };
    convMessages.push(userMsg);

    const assistantMsg: ChatMessage = {
      id: `msg-${now + 1}-a`,
      conversationId: conv.id,
      role: "assistant",
      text: "",
      createdAt: now + 1,
      sequence: convMessages.length + 1,
      toolCalls: [],
      permissions: []
    };
    convMessages.push(assistantMsg);
    this.messagesByConv.set(conv.id, convMessages);

    conv.status = "connecting";
    conv.updatedAt = Date.now();
    void this.repository?.saveConversation(conv);
    void this.repository?.saveMessage(userMsg);
    void this.repository?.saveMessage(assistantMsg);
    this.host.onStateChanged();

    try {
      const conn = await this.ensureConnection(workingDir);
      if (!conv.agentSessionId) {
        const systemPromptAppend = await this.host.resolveSystemPromptAppend(conv.workingDirectory);
        const sessionRes = await conn.createSession({
          cwd: conv.workingDirectory,
          systemPromptAppend
        });
        conv.agentSessionId = sessionRes.sessionId;
        this.sessionToConvId.set(sessionRes.sessionId, conv.id);

        if (sessionRes.configOptions) {
          this.configOptionsByConv.set(
            conv.id,
            sessionRes.configOptions.map((c) => ({
              id: c.id,
              name: c.name,
              category: c.category,
              currentValue: c.currentValue,
              options: c.options
            }))
          );
        }

        const targetMode = autonomyToAcpMode(settings.autonomyPreference);
        try {
          const updated = await conn.setConfigOption(sessionRes.sessionId, "mode", targetMode);
          if (updated.length > 0) {
            this.configOptionsByConv.set(
              conv.id,
              updated.map((c) => ({
                id: c.id,
                name: c.name,
                category: c.category,
                currentValue: c.currentValue,
                options: c.options
              }))
            );
          }
        } catch (err) {
          this.diagnostics.log("warn", "WorkspaceController", `Could not set mode ${targetMode}: ${String(err)}`);
        }
      }

      conv.status = "thinking";
      this.host.onStateChanged();

      const promptBlocks = await this.host.buildPromptBlocks(text, attachments);
      const result = await conn.sendPrompt(conv.agentSessionId, promptBlocks);

      if (result.stopReason === "cancelled") {
        conv.status = "cancelled";
      } else {
        conv.status = "completed";
        this.notifyUser("Antigravity finished", conv.title);
      }
      conv.updatedAt = Date.now();
      void this.repository?.saveConversation(conv);
      void this.repository?.saveMessage(assistantMsg);
      this.host.onStateChanged();
    } catch (err) {
      const msg = String(err);
      this.diagnostics.log("error", "WorkspaceController", `Prompt error: ${msg}`);
      assistantMsg.errorText = msg;
      conv.status = "failed";
      conv.updatedAt = Date.now();
      void this.repository?.saveConversation(conv);
      void this.repository?.saveMessage(assistantMsg);
      this.host.onStateChanged();
    }
  }

  async cancelActiveTurn(): Promise<void> {
    const conv = this.getActiveConversation();
    if (!conv?.agentSessionId || !this.connection) return;
    this.connection.cancel(conv.agentSessionId);
    conv.status = "cancelled";
    this.host.onStateChanged();
  }

  async setConfigOption(configId: string, value: string): Promise<void> {
    const conv = this.getActiveConversation();
    if (!conv?.agentSessionId || !this.connection) return;
    const updated = await this.connection.setConfigOption(conv.agentSessionId, configId, value);
    if (updated.length > 0) {
      this.configOptionsByConv.set(
        conv.id,
        updated.map((c) => ({
          id: c.id,
          name: c.name,
          category: c.category,
          currentValue: c.currentValue,
          options: c.options
        }))
      );
      this.host.onStateChanged();
    }
  }

  respondToPermission(requestId: string, optionId: string): void {
    if (!this.connection) return;
    const numericId = /^\d+$/.test(requestId) ? Number(requestId) : requestId;
    this.connection.respondToPermission(numericId, optionId);

    for (const [convId, msgs] of this.messagesByConv.entries()) {
      for (const msg of msgs) {
        const perm = msg.permissions?.find((p) => p.requestId === requestId);
        if (perm) {
          perm.status = "resolved";
          perm.selectedOptionId = optionId;
          const conv = this.conversations.find((c) => c.id === convId);
          if (conv && conv.status === "waiting_approval") {
            conv.status = "running_tools";
          }
          this.host.onMessageUpdated(convId, msg);
          this.host.onStateChanged();
          return;
        }
      }
    }
  }

  async closeAll(): Promise<void> {
    this.unsubEvents?.();
    this.unsubEvents = null;
    if (this.connection) {
      await this.connection.close();
      this.connection = null;
    }
    await this.processManager.stopAll();
    this.sessionToConvId.clear();
  }

  private async ensureConnection(workingDirectory: string): Promise<AgentConnection> {
    if (this.connection) return this.connection;
    if (this.connectingPromise) return this.connectingPromise;

    this.connectingPromise = (async () => {
      const provider = this.registry.get("antigravity");
      if (!provider) {
        throw new Error("Antigravity provider is not registered.");
      }
      const settings = this.host.getSettings();
      const conn = await provider.start({
        id: "default",
        providerId: "antigravity",
        displayName: "Antigravity",
        executablePath: settings.antigravityPath,
        args: settings.antigravityArgs,
        workingDirectory
      });
      await conn.initialize();
      this.unsubEvents = conn.onEvent((ev) => this.handleAgentEvent(ev));
      this.connection = conn;
      return conn;
    })();

    try {
      return await this.connectingPromise;
    } finally {
      this.connectingPromise = null;
    }
  }

  private async tryResumeSession(conv: Conversation): Promise<void> {
    if (!conv.agentSessionId) return;
    try {
      const conn = await this.ensureConnection(conv.workingDirectory || this.host.getVaultRootPath());
      const res = await conn.loadSession(conv.agentSessionId, conv.workingDirectory || this.host.getVaultRootPath());
      this.sessionToConvId.set(conv.agentSessionId, conv.id);
      conv.resumeWarning = undefined;
      if (res.configOptions) {
        this.configOptionsByConv.set(
          conv.id,
          res.configOptions.map((c) => ({
            id: c.id,
            name: c.name,
            category: c.category,
            currentValue: c.currentValue,
            options: c.options
          }))
        );
      }
    } catch (err) {
      this.diagnostics.log("warn", "SessionResume", `Could not resume session ${conv.agentSessionId}: ${String(err)}`);
      conv.resumeWarning = "Previous agent session could not be resumed. Sending a new prompt will start a fresh session.";
      conv.agentSessionId = undefined;
    }
  }

  private handleAgentEvent(ev: MappedAgentEvent): void {
    const convId = this.sessionToConvId.get(ev.sessionId);
    if (!convId) return;

    const conv = this.conversations.find((c) => c.id === convId);
    const msgs = this.messagesByConv.get(convId);
    if (!conv || !msgs) return;

    const lastAssistant = [...msgs].reverse().find((m) => m.role === "assistant");

    switch (ev.type) {
      case "message_chunk": {
        if (!lastAssistant) return;
        lastAssistant.text += ev.text;
        conv.status = "thinking";
        this.host.onMessageUpdated(convId, lastAssistant);
        break;
      }

      case "tool_call": {
        if (!lastAssistant) return;
        lastAssistant.toolCalls = lastAssistant.toolCalls ?? [];
        const existingIdx = lastAssistant.toolCalls.findIndex((t) => t.id === ev.toolCall.id);
        if (existingIdx >= 0) {
          lastAssistant.toolCalls[existingIdx] = {
            ...lastAssistant.toolCalls[existingIdx],
            ...ev.toolCall
          };
        } else {
          lastAssistant.toolCalls.push(ev.toolCall);
        }
        conv.status = "running_tools";
        this.host.onMessageUpdated(convId, lastAssistant);
        break;
      }

      case "permission_request": {
        if (!lastAssistant) return;
        lastAssistant.permissions = lastAssistant.permissions ?? [];
        lastAssistant.permissions.push({
          requestId: String(ev.requestId),
          sessionId: ev.sessionId,
          toolCallId: ev.toolCallId,
          title: ev.title,
          detail: ev.detail,
          providerName: "Antigravity",
          options: ev.options,
          status: "pending"
        });
        conv.status = "waiting_approval";
        this.notifyUser("Approval required", ev.title);
        this.host.onMessageUpdated(convId, lastAssistant);
        this.host.onStateChanged();
        break;
      }

      case "session_title": {
        conv.title = ev.title;
        this.host.onStateChanged();
        break;
      }

      case "available_commands": {
        this.slashCommandsByConv.set(convId, ev.commands);
        break;
      }

      case "config_options": {
        this.configOptionsByConv.set(convId, ev.configOptions);
        this.host.onStateChanged();
        break;
      }
    }
  }

  private notifyUser(title: string, body: string): void {
    new Notice(`${title}: ${body}`);
    if (typeof document !== "undefined" && !document.hasFocus() && typeof Notification !== "undefined" && Notification.permission === "granted") {
      new Notification(title, { body });
    }
  }
}
