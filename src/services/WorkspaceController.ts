import { Notice } from "obsidian";
import { MappedAgentEvent } from "../acp/EventMapper";
import { ProcessManager } from "../acp/ProcessManager";
import { extractModifiedVaultNotes } from "../context/SessionNotesTracker";
import { computeRollbackPlan } from "../context/VaultRollback";
import { ConversationRepository } from "../persistence/ConversationRepository";
import { ProviderRegistry } from "../providers/ProviderRegistry";
import { AcpConfigOption, AcpContentBlock } from "../types/acp";
import {
  AttachmentRecord,
  AutonomyMode,
  ChatMessage,
  Conversation,
  PluginSettings,
  SessionConfigOption,
  SlashCommandItem,
  VaultMutationRecord,
  VaultSnapshotEntry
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
  saveSettings?: (settings: PluginSettings) => Promise<void>;
  getVaultRootPath: () => string;
  buildPromptBlocks: (text: string, attachments: AttachmentRecord[]) => Promise<AcpContentBlock[]>;
  resolveSystemPromptAppend: (cwd: string) => Promise<string | undefined>;
  capturePreTurnVaultState?: () => Promise<Map<string, string>>;
  revertVaultSnapshots?: (snapshots: VaultSnapshotEntry[]) => Promise<number>;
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
  private initializingSessions = new Set<string>();
  private resumingPromises = new Map<string, Promise<void>>();
  private preTurnContentsByConv = new Map<string, Map<string, string>>();
  private activeConversationId: string | null = null;
  private connection: AgentConnection | null = null;
  private unsubEvents: (() => void) | null = null;
  private connectingPromise: Promise<AgentConnection> | null = null;

  private globalConfigOptions: SessionConfigOption[] = [];
  private globalSlashCommands: SlashCommandItem[] = [];
  private draftConfigValues = new Map<string, string>();
  private warmedUp = false;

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

    const settings = this.host.getSettings();
    if (settings.cachedConfigOptions && settings.cachedConfigOptions.length > 0) {
      this.globalConfigOptions = settings.cachedConfigOptions;
    }
    if (settings.cachedSlashCommands && settings.cachedSlashCommands.length > 0) {
      this.globalSlashCommands = settings.cachedSlashCommands;
    }
    if (settings.defaultModelId) {
      this.draftConfigValues.set("model", settings.defaultModelId);
    }
    if (settings.defaultThoughtLevel) {
      this.draftConfigValues.set("thought_level", settings.defaultThoughtLevel);
    }
    this.draftConfigValues.set("mode", autonomyToAcpMode(settings.autonomyPreference));
  }

  async warmUp(): Promise<void> {
    if (this.warmedUp) return;
    this.warmedUp = true;
    try {
      const settings = this.host.getSettings();
      const cwd = settings.defaultWorkingDirectory || this.host.getVaultRootPath();
      const conn = await this.ensureConnection(cwd);
      if (this.globalConfigOptions.length === 0 || this.globalSlashCommands.length === 0) {
        const probe = await conn.createSession({ cwd });
        if (probe.configOptions) {
          this.updateGlobalConfigCache(probe.configOptions);
        }
        await conn.closeSession(probe.sessionId);
        this.host.onStateChanged();
      }
    } catch (err) {
      this.diagnostics.log("warn", "WarmUp", `Background warm-up failed: ${String(err)}`);
    }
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

  getConfigOptions(conversationId: string | null): SessionConfigOption[] {
    if (conversationId) {
      const convOpts = this.configOptionsByConv.get(conversationId);
      if (convOpts && convOpts.length > 0) return convOpts;

      const conv = this.conversations.find((c) => c.id === conversationId);
      if (conv && this.globalConfigOptions.length > 0) {
        return this.globalConfigOptions.map((opt) => ({
          ...opt,
          currentValue:
            (opt.id === "model" && conv.modelId) ||
            (opt.id === "thought_level" && conv.thoughtLevel) ||
            (opt.id === "mode" && conv.modeId) ||
            opt.currentValue
        }));
      }
    }

    return this.globalConfigOptions.map((opt) => ({
      ...opt,
      currentValue: this.draftConfigValues.get(opt.id) ?? opt.currentValue
    }));
  }

  getSlashCommands(conversationId?: string | null): SlashCommandItem[] {
    if (conversationId) {
      const convCmds = this.slashCommandsByConv.get(conversationId);
      if (convCmds && convCmds.length > 0) return convCmds;
    }
    return this.globalSlashCommands;
  }

  startNewConversation(): void {
    this.activeConversationId = null;
    this.persistActiveConversationId(null);
    this.host.onStateChanged();
  }

  async selectConversation(conversationId: string): Promise<void> {
    this.activeConversationId = conversationId;
    this.persistActiveConversationId(conversationId);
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

  togglePinConversation(conversationId: string): void {
    const conv = this.conversations.find((c) => c.id === conversationId);
    if (!conv) return;
    conv.pinned = !conv.pinned;
    void this.repository?.saveConversation(conv);
    this.host.onStateChanged();
  }

  async forkConversation(conversationId: string, upToMessageId?: string): Promise<void> {
    const sourceConv = this.conversations.find((c) => c.id === conversationId);
    if (!sourceConv) return;
    if (!sourceConv.agentSessionId) {
      new Notice("Send at least one message before forking this conversation.");
      return;
    }

    try {
      const cwd = sourceConv.workingDirectory || this.host.getVaultRootPath();
      const conn = await this.ensureConnection(cwd);
      if (!this.sessionToConvId.has(sourceConv.agentSessionId)) {
        await this.tryResumeSession(sourceConv);
      }
      if (!sourceConv.agentSessionId) {
        new Notice("Could not fork because the previous session could not be resumed.");
        return;
      }

      const forked = await conn.forkSession(sourceConv.agentSessionId, cwd);
      const now = Date.now();
      const newId = `conv-${now}-${Math.random().toString(36).slice(2, 7)}`;

      const newConv: Conversation = {
        id: newId,
        title: `${sourceConv.title} (Fork)`,
        providerId: sourceConv.providerId,
        profileId: sourceConv.profileId,
        createdAt: now,
        updatedAt: now,
        status: "ready",
        workingDirectory: cwd,
        agentSessionId: forked.sessionId,
        modelId: sourceConv.modelId,
        thoughtLevel: sourceConv.thoughtLevel,
        modeId: sourceConv.modeId,
        pinned: false,
        archived: false
      };

      this.sessionToConvId.set(forked.sessionId, newId);
      if (forked.configOptions) {
        this.applyConfigOptionsToConv(newConv, forked.configOptions);
      }

      const toRestore: Array<[string, string | undefined]> = [
        ["model", sourceConv.modelId],
        ["thought_level", sourceConv.thoughtLevel],
        ["mode", sourceConv.modeId]
      ];
      for (const [cfgId, val] of toRestore) {
        if (!val) continue;
        try {
          const updated = await conn.setConfigOption(forked.sessionId, cfgId, val);
          if (updated.length > 0) {
            this.applyConfigOptionsToConv(newConv, updated);
          }
        } catch {
          // Keep existing option if provider rejects.
        }
      }

      const sourceMsgs = this.messagesByConv.get(sourceConv.id) ?? [];
      let sliceEnd = sourceMsgs.length;
      if (upToMessageId) {
        const idx = sourceMsgs.findIndex((m) => m.id === upToMessageId);
        if (idx >= 0) sliceEnd = idx + 1;
      }

      const clonedMsgs: ChatMessage[] = sourceMsgs.slice(0, sliceEnd).map((m, i) => ({
        ...m,
        id: `${m.id}-fork-${now}-${i}`,
        conversationId: newId,
        sequence: i + 1
      }));

      this.conversations.unshift(newConv);
      this.messagesByConv.set(newId, clonedMsgs);
      this.activeConversationId = newId;
      this.persistActiveConversationId(newId);

      await this.repository?.saveConversation(newConv);
      for (const msg of clonedMsgs) {
        await this.repository?.saveMessage(msg);
      }

      new Notice("Conversation forked.");
      this.host.onStateChanged();
    } catch (err) {
      this.diagnostics.log("error", "ForkConversation", String(err));
      new Notice(`Fork failed: ${String(err)}`);
    }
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
      this.persistActiveConversationId(null);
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
        modelId: this.draftConfigValues.get("model"),
        thoughtLevel: this.draftConfigValues.get("thought_level"),
        modeId: this.draftConfigValues.get("mode"),
        archived: false
      };
      this.conversations.unshift(conv);
      this.messagesByConv.set(id, []);
      this.activeConversationId = id;
      this.persistActiveConversationId(id);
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
      startedAt: now,
      sequence: convMessages.length + 1,
      toolCalls: [],
      planSteps: [],
      permissions: []
    };
    convMessages.push(assistantMsg);
    this.messagesByConv.set(conv.id, convMessages);

    conv.status = "connecting";
    conv.updatedAt = Date.now();
    await this.repository?.saveConversation(conv);
    await this.repository?.saveMessage(userMsg);
    await this.repository?.saveMessage(assistantMsg);
    this.host.onStateChanged();

    try {
      const conn = await this.ensureConnection(workingDir);
      if (conv.agentSessionId && !this.sessionToConvId.has(conv.agentSessionId)) {
        await this.tryResumeSession(conv);
      }

      if (!conv.agentSessionId) {
        const desiredModel = conv.modelId ?? this.draftConfigValues.get("model");
        const desiredThought = conv.thoughtLevel ?? this.draftConfigValues.get("thought_level");
        const desiredMode =
          conv.modeId ??
          this.draftConfigValues.get("mode") ??
          autonomyToAcpMode(settings.autonomyPreference);

        const systemPromptAppend = await this.host.resolveSystemPromptAppend(conv.workingDirectory);
        const sessionRes = await conn.createSession({
          cwd: conv.workingDirectory,
          systemPromptAppend
        });
        conv.agentSessionId = sessionRes.sessionId;
        this.sessionToConvId.set(sessionRes.sessionId, conv.id);
        this.initializingSessions.add(sessionRes.sessionId);

        let finalConfigOptions = sessionRes.configOptions ?? [];

        try {
          const desiredValues: Array<[string, string | undefined]> = [
            ["model", desiredModel],
            ["thought_level", desiredThought],
            ["mode", desiredMode]
          ];
          for (const [cfgId, val] of desiredValues) {
            if (!val) continue;
            try {
              const updated = await conn.setConfigOption(sessionRes.sessionId, cfgId, val);
              if (updated.length > 0) {
                finalConfigOptions = updated;
              }
            } catch (err) {
              this.diagnostics.log("warn", "WorkspaceController", `Could not set ${cfgId}=${val}: ${String(err)}`);
            }
          }
        } finally {
          this.initializingSessions.delete(sessionRes.sessionId);
        }

        if (finalConfigOptions.length > 0) {
          this.applyConfigOptionsToConv(conv, finalConfigOptions);
        }
        await this.repository?.saveConversation(conv);
      }

      conv.status = "thinking";
      this.host.onStateChanged();

      if (this.host.capturePreTurnVaultState) {
        try {
          const snapshotMap = await this.host.capturePreTurnVaultState();
          this.preTurnContentsByConv.set(conv.id, snapshotMap);
        } catch (err) {
          this.diagnostics.log("warn", "VaultSnapshot", `Pre-turn snapshot failed: ${String(err)}`);
        }
      }

      const promptBlocks = await this.host.buildPromptBlocks(text, attachments);
      const result = await conn.sendPrompt(conv.agentSessionId, promptBlocks);

      if (result.stopReason === "cancelled") {
        conv.status = "cancelled";
      } else {
        conv.status = "completed";
        this.notifyUser("Antigravity finished", conv.title);
      }
      assistantMsg.completedAt = Date.now();
      conv.updatedAt = Date.now();
      this.preTurnContentsByConv.delete(conv.id);
      await this.repository?.saveConversation(conv);
      await this.repository?.saveMessage(assistantMsg);
      this.host.onStateChanged();
    } catch (err) {
      const msg = String(err);
      this.diagnostics.log("error", "WorkspaceController", `Prompt error: ${msg}`);
      assistantMsg.errorText = msg;
      assistantMsg.completedAt = Date.now();
      conv.status = "failed";
      conv.updatedAt = Date.now();
      this.preTurnContentsByConv.delete(conv.id);
      await this.repository?.saveConversation(conv);
      await this.repository?.saveMessage(assistantMsg);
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

  async undoToMessage(
    conversationId: string,
    messageId: string,
    revertVaultChanges = true
  ): Promise<string | null> {
    const conv = this.conversations.find((c) => c.id === conversationId);
    const msgs = this.messagesByConv.get(conversationId);
    if (!conv || !msgs) return null;

    const target = msgs.find((m) => m.id === messageId);
    if (!target) return null;

    const restoredText = target.text;
    const undoneMsgs = msgs.filter((m) => m.sequence >= target.sequence);
    const remaining = msgs.filter((m) => m.sequence < target.sequence);

    if (revertVaultChanges && this.host.revertVaultSnapshots) {
      const plan = computeRollbackPlan(undoneMsgs, this.host.getVaultRootPath());
      if (plan.length > 0) {
        const revertedCount = await this.host.revertVaultSnapshots(plan);
        if (revertedCount > 0) {
          new Notice(
            revertedCount === 1
              ? "Reverted 1 Vault note."
              : `Reverted ${revertedCount} Vault notes.`
          );
        }
      }
    }

    this.messagesByConv.set(conversationId, remaining);

    if (conv.agentSessionId) {
      if (this.connection) {
        void this.connection.closeSession(conv.agentSessionId);
      }
      this.sessionToConvId.delete(conv.agentSessionId);
      conv.agentSessionId = undefined;
    }

    conv.status = "ready";
    conv.updatedAt = Date.now();
    await this.repository?.deleteMessagesFromSequence(conversationId, target.sequence);
    await this.repository?.saveConversation(conv);
    this.host.onStateChanged();
    return restoredText;
  }

  async setConfigOption(configId: string, value: string): Promise<void> {
    this.draftConfigValues.set(configId, value);
    const settings = this.host.getSettings();
    if (configId === "model") settings.defaultModelId = value;
    if (configId === "thought_level") settings.defaultThoughtLevel = value;
    void this.host.saveSettings?.(settings);

    const conv = this.getActiveConversation();
    if (!conv) {
      this.host.onStateChanged();
      return;
    }

    if (configId === "model") conv.modelId = value;
    if (configId === "thought_level") conv.thoughtLevel = value;
    if (configId === "mode") conv.modeId = value;

    const existingConvOpts = this.configOptionsByConv.get(conv.id);
    if (existingConvOpts) {
      this.configOptionsByConv.set(
        conv.id,
        existingConvOpts.map((opt) => (opt.id === configId ? { ...opt, currentValue: value } : opt))
      );
    }

    if (conv.agentSessionId && this.connection) {
      const updated = await this.connection.setConfigOption(conv.agentSessionId, configId, value);
      if (updated.length > 0) {
        this.applyConfigOptionsToConv(conv, updated);
      }
    }
    await this.repository?.saveConversation(conv);
    this.host.onStateChanged();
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
          void this.repository?.saveMessage(msg);
          this.host.onMessageUpdated(convId, msg);
          this.host.onStateChanged();
          return;
        }
      }
    }
  }

  recordVaultMutation(mutation: VaultMutationRecord): void {
    const isActiveTurn = (c: Conversation): boolean =>
      c.status === "connecting" ||
      c.status === "thinking" ||
      c.status === "running_tools" ||
      c.status === "waiting_approval";

    const activeConv = this.getActiveConversation();
    const targetConv =
      activeConv && isActiveTurn(activeConv)
        ? activeConv
        : this.conversations.find(isActiveTurn);
    if (!targetConv) return;

    const msgs = this.messagesByConv.get(targetConv.id);
    if (!msgs) return;
    const lastAssistant = [...msgs].reverse().find((m) => m.role === "assistant");
    if (!lastAssistant) return;

    lastAssistant.vaultMutations = lastAssistant.vaultMutations ?? [];
    lastAssistant.vaultMutations.push(mutation);
    this.captureSnapshotForVaultPath(targetConv.id, lastAssistant, mutation.vaultPath);
    this.host.onMessageUpdated(targetConv.id, lastAssistant);
  }

  private captureSnapshotForVaultPath(
    convId: string,
    assistantMsg: ChatMessage,
    vaultPath: string
  ): void {
    assistantMsg.vaultSnapshots = assistantMsg.vaultSnapshots ?? [];
    if (assistantMsg.vaultSnapshots.some((s) => s.vaultPath === vaultPath)) {
      return;
    }
    const preTurnMap = this.preTurnContentsByConv.get(convId);
    if (!preTurnMap) return;

    if (preTurnMap.has(vaultPath)) {
      assistantMsg.vaultSnapshots.push({
        vaultPath,
        existedBefore: true,
        previousContent: preTurnMap.get(vaultPath)
      });
    } else {
      assistantMsg.vaultSnapshots.push({
        vaultPath,
        existedBefore: false
      });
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
    const inflight = this.resumingPromises.get(conv.id);
    if (inflight) return inflight;

    const promise = (async () => {
      try {
        const cwd = conv.workingDirectory || this.host.getVaultRootPath();
        const conn = await this.ensureConnection(cwd);
        const res = await conn.resumeSession(conv.agentSessionId!, cwd);
        this.sessionToConvId.set(conv.agentSessionId!, conv.id);
        conv.resumeWarning = undefined;

        const savedModel = conv.modelId;
        const savedThought = conv.thoughtLevel;
        const savedMode = conv.modeId;

        if (res.configOptions) {
          this.applyConfigOptionsToConv(conv, res.configOptions);
        }

        const toRestore: Array<[string, string | undefined]> = [
          ["model", savedModel],
          ["thought_level", savedThought],
          ["mode", savedMode]
        ];
        for (const [cfgId, val] of toRestore) {
          if (!val) continue;
          try {
            const updated = await conn.setConfigOption(conv.agentSessionId!, cfgId, val);
            if (updated.length > 0) {
              this.applyConfigOptionsToConv(conv, updated);
            }
          } catch (err) {
            this.diagnostics.log("warn", "SessionResume", `Could not restore ${cfgId}=${val}: ${String(err)}`);
          }
        }
      } catch (err) {
        this.diagnostics.log(
          "warn",
          "SessionResume",
          `Could not resume session ${conv.agentSessionId}: ${String(err)}`
        );
        conv.resumeWarning =
          "Previous agent session could not be resumed. Sending a new prompt will start a fresh session.";
        conv.agentSessionId = undefined;
        await this.repository?.saveConversation(conv);
      }
    })();

    this.resumingPromises.set(conv.id, promise);
    try {
      await promise;
    } finally {
      this.resumingPromises.delete(conv.id);
    }
  }

  private applyConfigOptionsToConv(conv: Conversation, options: AcpConfigOption[]): void {
    const mapped: SessionConfigOption[] = options.map((c) => ({
      id: c.id,
      name: c.name,
      category: c.category,
      currentValue: c.currentValue,
      options: c.options
    }));
    this.configOptionsByConv.set(conv.id, mapped);
    this.updateGlobalConfigCache(options);

    for (const opt of mapped) {
      if (opt.id === "model") conv.modelId = opt.currentValue;
      if (opt.id === "thought_level") conv.thoughtLevel = opt.currentValue;
      if (opt.id === "mode") conv.modeId = opt.currentValue;
    }
  }

  private updateGlobalConfigCache(options: AcpConfigOption[]): void {
    const mapped: SessionConfigOption[] = options.map((c) => ({
      id: c.id,
      name: c.name,
      category: c.category,
      currentValue: c.currentValue,
      options: c.options
    }));
    this.globalConfigOptions = mapped;
    const settings = this.host.getSettings();
    settings.cachedConfigOptions = mapped;
    void this.host.saveSettings?.(settings);
  }

  private handleAgentEvent(ev: MappedAgentEvent): void {
    if (ev.type === "available_commands") {
      this.globalSlashCommands = ev.commands;
      const settings = this.host.getSettings();
      settings.cachedSlashCommands = ev.commands;
      void this.host.saveSettings?.(settings);
      const mappedConvId = this.sessionToConvId.get(ev.sessionId);
      if (mappedConvId) {
        this.slashCommandsByConv.set(mappedConvId, ev.commands);
      }
      return;
    }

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
          const prev = lastAssistant.toolCalls[existingIdx]!;
          lastAssistant.toolCalls[existingIdx] = {
            ...prev,
            ...ev.toolCall,
            addedLines: ev.toolCall.addedLines ?? prev.addedLines,
            removedLines: ev.toolCall.removedLines ?? prev.removedLines
          };
        } else {
          lastAssistant.toolCalls.push(ev.toolCall);
        }
        conv.status = "running_tools";
        const touchedInTool = extractModifiedVaultNotes([lastAssistant], this.host.getVaultRootPath());
        for (const t of touchedInTool) {
          this.captureSnapshotForVaultPath(convId, lastAssistant, t.vaultPath);
        }
        this.host.onMessageUpdated(convId, lastAssistant);
        break;
      }

      case "plan": {
        if (!lastAssistant) return;
        lastAssistant.planSteps = ev.steps;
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
        void this.repository?.saveConversation(conv);
        this.host.onStateChanged();
        break;
      }

      case "config_options": {
        if (this.initializingSessions.has(ev.sessionId)) {
          return;
        }
        this.configOptionsByConv.set(convId, ev.configOptions);
        this.host.onStateChanged();
        break;
      }
    }
  }

  private persistActiveConversationId(conversationId: string | null): void {
    const settings = this.host.getSettings();
    settings.lastActiveConversationId = conversationId;
    void this.host.saveSettings?.(settings);
  }

  private notifyUser(title: string, body: string): void {
    new Notice(`${title}: ${body}`);
    if (
      typeof document !== "undefined" &&
      !document.hasFocus() &&
      typeof Notification !== "undefined" &&
      Notification.permission === "granted"
    ) {
      new Notification(title, { body });
    }
  }
}
