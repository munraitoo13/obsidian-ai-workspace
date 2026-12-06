import { Notice } from "obsidian";
import { setTimeout as delayTimeout } from "node:timers";
import { computeLineDiffStats, MappedAgentEvent } from "../acp/EventMapper";
import { ProcessManager } from "../acp/ProcessManager";
import { extractModifiedVaultNotes } from "../context/SessionNotesTracker";
import { computeRollbackPlan } from "../context/VaultRollback";
import { ConversationRepository } from "../persistence/ConversationRepository";
import { ProviderRegistry } from "../providers/ProviderRegistry";
import { AcpAgentCapabilities, AcpConfigOption, AcpContentBlock, AcpSessionResult } from "../types/acp";
import {
  AttachmentRecord,
  AutonomyMode,
  ChatMessage,
  Conversation,
  DEFAULT_PROVIDERS,
  PluginSettings,
  ProviderId,
  ProviderProfileSettings,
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

export function extractSessionConfigOptions(res: AcpSessionResult): AcpConfigOption[] {
  if (res.configOptions && res.configOptions.length > 0) {
    return res.configOptions;
  }

  const synthesized: AcpConfigOption[] = [];
  if (res.models?.availableModels && res.models.availableModels.length > 0) {
    synthesized.push({
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: res.models.currentModelId ?? res.models.availableModels[0]!.modelId,
      options: res.models.availableModels.map((m) => ({
        value: m.modelId,
        name: m.name
      }))
    });
  }

  if (res.modes?.availableModes && res.modes.availableModes.length > 0) {
    synthesized.push({
      id: "mode",
      name: "Mode",
      category: "mode",
      type: "select",
      currentValue: res.modes.currentModeId ?? res.modes.availableModes[0]!.id,
      options: res.modes.availableModes.map((m) => ({
        value: m.id,
        name: m.name,
        description: m.description
      }))
    });
  }

  return synthesized;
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
  private draftProviderId: ProviderId;

  private connections = new Map<string, AgentConnection>();
  private unsubEventsByProvider = new Map<string, () => void>();
  private connectingPromises = new Map<string, Promise<AgentConnection>>();
  private capabilitiesByProvider = new Map<string, AcpAgentCapabilities>();

  private configOptionsByProvider = new Map<string, SessionConfigOption[]>();
  private slashCommandsByProvider = new Map<string, SlashCommandItem[]>();
  private draftConfigValuesByProvider = new Map<string, Map<string, string>>();
  private warmingUpProviders = new Set<string>();
  private detectedProviderIds = new Set<ProviderId>();
  private availabilityScanned = false;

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
    this.draftProviderId = settings.defaultProviderId ?? "antigravity";

    if (settings.cachedConfigOptionsByProvider) {
      for (const [pid, opts] of Object.entries(settings.cachedConfigOptionsByProvider)) {
        if (opts && opts.length > 0) {
          this.configOptionsByProvider.set(pid, opts);
        }
      }
    } else if (settings.cachedConfigOptions && settings.cachedConfigOptions.length > 0) {
      this.configOptionsByProvider.set("antigravity", settings.cachedConfigOptions);
    }

    if (settings.cachedSlashCommandsByProvider) {
      for (const [pid, cmds] of Object.entries(settings.cachedSlashCommandsByProvider)) {
        if (cmds && cmds.length > 0) {
          this.slashCommandsByProvider.set(pid, cmds);
        }
      }
    } else if (settings.cachedSlashCommands && settings.cachedSlashCommands.length > 0) {
      this.slashCommandsByProvider.set("antigravity", settings.cachedSlashCommands);
    }

    const antiDraft = this.getDraftConfigMap("antigravity");
    if (settings.defaultModelId) {
      antiDraft.set("model", settings.defaultModelId);
    }
    if (settings.defaultThoughtLevel) {
      antiDraft.set("thought_level", settings.defaultThoughtLevel);
    }
    antiDraft.set("mode", autonomyToAcpMode(settings.autonomyPreference));
  }

  private getDraftConfigMap(providerId: string): Map<string, string> {
    let map = this.draftConfigValuesByProvider.get(providerId);
    if (!map) {
      map = new Map<string, string>();
      this.draftConfigValuesByProvider.set(providerId, map);
    }
    return map;
  }

  private getProviderSettings(providerId: string): ProviderProfileSettings {
    const settings = this.host.getSettings();
    const configured = settings.providers?.[providerId as ProviderId];
    const fallback = DEFAULT_PROVIDERS[providerId as ProviderId] ?? { executablePath: "", args: [] };

    if (providerId === "antigravity") {
      return {
        executablePath: configured?.executablePath || settings.antigravityPath || "",
        args: configured?.args && configured.args.length > 0 ? configured.args : settings.antigravityArgs,
        allowNpxFallback: configured?.allowNpxFallback,
        displayName: configured?.displayName
      };
    }

    return {
      executablePath: configured?.executablePath ?? fallback.executablePath,
      args: configured?.args && configured.args.length > 0 ? configured.args : fallback.args,
      allowNpxFallback: configured?.allowNpxFallback ?? fallback.allowNpxFallback,
      displayName: configured?.displayName ?? fallback.displayName
    };
  }

  async refreshAvailableProviders(): Promise<void> {
    const providers = this.registry.list();
    const detected = new Set<ProviderId>();

    await Promise.all(
      providers.map(async (provider) => {
        const pid = provider.id as ProviderId;
        const profile = this.getProviderSettings(pid);
        try {
          const avail = await provider.detect(profile.executablePath, profile.allowNpxFallback);
          if (avail.available) {
            detected.add(pid);
          }
        } catch {
          // Treat failed detection as unavailable.
        }
      })
    );

    this.detectedProviderIds = detected;
    this.availabilityScanned = true;
    if (detected.size > 0 && !detected.has(this.draftProviderId)) {
      const firstDetected = providers.find((p) => detected.has(p.id as ProviderId));
      if (firstDetected) {
        this.draftProviderId = firstDetected.id as ProviderId;
      }
    }
    this.host.onStateChanged();
  }

  getAvailableProviders(): Array<{ id: ProviderId; displayName: string }> {
    const settings = this.host.getSettings();
    const all = this.registry.list().map((p) => {
      const id = p.id as ProviderId;
      const customName = id === "custom" ? settings.providers?.custom?.displayName?.trim() : "";
      return {
        id,
        displayName: customName || p.displayName
      };
    });

    if (!this.availabilityScanned) {
      return all;
    }

    if (this.detectedProviderIds.size === 0) {
      const fallbackId = settings.defaultProviderId ?? "antigravity";
      const fallback = all.filter((p) => p.id === fallbackId);
      return fallback.length > 0 ? fallback : all.slice(0, 1);
    }

    const activeConvProvider = this.getActiveConversation()?.providerId as ProviderId | undefined;
    return all.filter((p) => this.detectedProviderIds.has(p.id) || p.id === activeConvProvider);
  }

  getActiveProviderId(conversationId?: string | null): ProviderId {
    if (conversationId) {
      const conv = this.conversations.find((c) => c.id === conversationId);
      if (conv) return (conv.providerId as ProviderId) || "antigravity";
    }
    const active = this.getActiveConversation();
    if (active) return (active.providerId as ProviderId) || "antigravity";
    return this.draftProviderId;
  }

  getProviderDisplayName(providerId: string): string {
    const found = this.getAvailableProviders().find((p) => p.id === providerId);
    return found?.displayName ?? providerId;
  }

  setDraftProvider(providerId: ProviderId): void {
    if (!this.registry.get(providerId)) return;
    this.draftProviderId = providerId;
    this.host.onStateChanged();
    void this.warmUp(providerId);
  }

  supportsFork(conversationId?: string | null): boolean {
    const pid = this.getActiveProviderId(conversationId);
    const caps = this.capabilitiesByProvider.get(pid);
    if (!caps) {
      return pid === "antigravity";
    }
    return Boolean(caps.sessionCapabilities?.fork);
  }

  isWarmingUp(providerId?: ProviderId): boolean {
    const pid = providerId ?? this.getActiveProviderId();
    return this.warmingUpProviders.has(pid);
  }

  async warmUp(providerId?: ProviderId): Promise<void> {
    const pid = providerId ?? this.getActiveProviderId();
    if (this.warmingUpProviders.has(pid)) return;
    const cachedOpts = this.configOptionsByProvider.get(pid) ?? [];
    const cachedCmds = this.slashCommandsByProvider.get(pid) ?? [];
    if (cachedOpts.length > 0 && cachedCmds.length > 0) return;

    this.warmingUpProviders.add(pid);
    this.host.onStateChanged();

    try {
      const settings = this.host.getSettings();
      const cwd = settings.defaultWorkingDirectory || this.host.getVaultRootPath();
      const conn = await this.ensureConnection(pid, cwd);
      const probe = await conn.createSession({ cwd });
      const extracted = extractSessionConfigOptions(probe);
      if (extracted.length > 0) {
        this.updateProviderConfigCache(pid, extracted);
      } else {
        await new Promise<void>((resolve) => {
          delayTimeout(resolve, 300);
        });
      }
      try {
        await conn.closeSession(probe.sessionId);
      } catch {
        // Provider may not implement session/close.
      }
    } catch (err) {
      this.diagnostics.log("warn", "WarmUp", `Background warm-up (${pid}) failed: ${String(err)}`);
    } finally {
      this.warmingUpProviders.delete(pid);
      this.host.onStateChanged();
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
    const pid = this.getActiveProviderId(conversationId);
    const providerCached = this.configOptionsByProvider.get(pid) ?? [];

    if (conversationId) {
      const convOpts = this.configOptionsByConv.get(conversationId);
      if (convOpts && convOpts.length > 0) return convOpts;

      const conv = this.conversations.find((c) => c.id === conversationId);
      if (conv && providerCached.length > 0) {
        return providerCached.map((opt) => ({
          ...opt,
          currentValue:
            (opt.id === "model" && conv.modelId) ||
            (opt.id === "thought_level" && conv.thoughtLevel) ||
            (opt.id === "mode" && conv.modeId) ||
            opt.currentValue
        }));
      }
    }

    const draftMap = this.getDraftConfigMap(pid);
    return providerCached.map((opt) => ({
      ...opt,
      currentValue: draftMap.get(opt.id) ?? opt.currentValue
    }));
  }

  getSlashCommands(conversationId?: string | null): SlashCommandItem[] {
    if (conversationId) {
      const convCmds = this.slashCommandsByConv.get(conversationId);
      if (convCmds && convCmds.length > 0) return convCmds;
    }
    const pid = this.getActiveProviderId(conversationId);
    return this.slashCommandsByProvider.get(pid) ?? [];
  }

  startNewConversation(): void {
    this.activeConversationId = null;
    this.draftProviderId = this.host.getSettings().defaultProviderId ?? "antigravity";
    this.persistActiveConversationId(null);
    this.host.onStateChanged();
    if ((this.configOptionsByProvider.get(this.draftProviderId) ?? []).length === 0) {
      void this.warmUp(this.draftProviderId);
    }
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
      const pid = sourceConv.providerId || "antigravity";
      const cwd = sourceConv.workingDirectory || this.host.getVaultRootPath();
      const conn = await this.ensureConnection(pid, cwd);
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
      const forkedOpts = extractSessionConfigOptions(forked);
      if (forkedOpts.length > 0) {
        this.applyConfigOptionsToConv(newConv, forkedOpts);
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
    const conn = conv ? this.connections.get(conv.providerId) : undefined;
    if (conv?.agentSessionId && conn) {
      void conn.closeSession(conv.agentSessionId);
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

  async detectAndTestConnection(providerId?: ProviderId): Promise<{ ok: boolean; summary: string }> {
    const pid = providerId ?? this.getActiveProviderId();
    const provider = this.registry.get(pid);
    if (!provider) {
      return { ok: false, summary: `Provider ${pid} is not registered.` };
    }

    const settings = this.host.getSettings();
    const profile = this.getProviderSettings(pid);
    const availability = await provider.detect(profile.executablePath, profile.allowNpxFallback);
    if (!availability.available || !availability.executablePath) {
      return {
        ok: false,
        summary: availability.reason ?? `${provider.displayName} executable not found.`
      };
    }

    try {
      const displayName = profile.displayName?.trim() || provider.displayName;
      const conn = await provider.start({
        id: "test",
        providerId: pid,
        displayName,
        executablePath: profile.executablePath,
        args: profile.args,
        allowNpxFallback: profile.allowNpxFallback,
        workingDirectory: settings.defaultWorkingDirectory || this.host.getVaultRootPath()
      });
      const init = await conn.initialize();
      await conn.close();
      return {
        ok: true,
        summary: `Connected: ${init.agentInfo?.name ?? displayName} ${init.agentInfo?.version ?? ""} (${availability.executablePath})`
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
      const pid = this.draftProviderId;
      const draftMap = this.getDraftConfigMap(pid);
      const id = `conv-${now}-${Math.random().toString(36).slice(2, 7)}`;
      conv = {
        id,
        title: text ? text.slice(0, 48) : attachments[0]?.name ?? "New conversation",
        providerId: pid,
        profileId: "default",
        createdAt: now,
        updatedAt: now,
        status: "connecting",
        workingDirectory: workingDir,
        modelId: draftMap.get("model"),
        thoughtLevel: draftMap.get("thought_level"),
        modeId: draftMap.get("mode"),
        archived: false
      };
      this.conversations.unshift(conv);
      this.messagesByConv.set(id, []);
      this.activeConversationId = id;
      this.persistActiveConversationId(id);
    }

    const pid = conv.providerId || "antigravity";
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
      const conn = await this.ensureConnection(pid, workingDir);
      if (conv.agentSessionId && !this.sessionToConvId.has(conv.agentSessionId)) {
        await this.tryResumeSession(conv);
      }

      if (!conv.agentSessionId) {
        const draftMap = this.getDraftConfigMap(pid);
        const desiredModel = conv.modelId ?? draftMap.get("model");
        const desiredThought = conv.thoughtLevel ?? draftMap.get("thought_level");
        const desiredMode =
          conv.modeId ??
          draftMap.get("mode") ??
          (pid === "antigravity" ? autonomyToAcpMode(settings.autonomyPreference) : undefined);

        const systemPromptAppend = await this.host.resolveSystemPromptAppend(conv.workingDirectory);
        const sessionRes = await conn.createSession({
          cwd: conv.workingDirectory,
          systemPromptAppend
        });
        conv.agentSessionId = sessionRes.sessionId;
        this.sessionToConvId.set(sessionRes.sessionId, conv.id);
        this.initializingSessions.add(sessionRes.sessionId);

        let finalConfigOptions = extractSessionConfigOptions(sessionRes);

        try {
          const desiredValues: Array<[string, string | undefined]> = [
            ["model", desiredModel],
            ["thought_level", desiredThought],
            ["mode", desiredMode]
          ];
          for (const [cfgId, val] of desiredValues) {
            if (!val) continue;
            if (finalConfigOptions.length > 0) {
              const opt = finalConfigOptions.find((o) => o.id === cfgId);
              if (!opt) continue;
              if (opt.options.length > 0 && !opt.options.some((c) => c.value === val)) continue;
            }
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
        this.notifyUser(`${conn.displayName} finished`, conv.title);
      }
      assistantMsg.completedAt = Date.now();
      conv.updatedAt = Date.now();
      this.preTurnContentsByConv.delete(conv.id);
      await this.repository?.saveConversation(conv);
      await this.repository?.saveMessage(assistantMsg);
      this.host.onMessageUpdated(conv.id, assistantMsg);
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
      this.host.onMessageUpdated(conv.id, assistantMsg);
      this.host.onStateChanged();
    }
  }

  async cancelActiveTurn(): Promise<void> {
    const conv = this.getActiveConversation();
    if (!conv?.agentSessionId) return;
    const conn = this.connections.get(conv.providerId);
    if (!conn) return;
    conn.cancel(conv.agentSessionId);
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
      const conn = this.connections.get(conv.providerId);
      if (conn) {
        void conn.closeSession(conv.agentSessionId);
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
    const conv = this.getActiveConversation();
    const pid = conv ? conv.providerId : this.draftProviderId;
    this.getDraftConfigMap(pid).set(configId, value);

    if (pid === "antigravity") {
      const settings = this.host.getSettings();
      if (configId === "model") settings.defaultModelId = value;
      if (configId === "thought_level") settings.defaultThoughtLevel = value;
      void this.host.saveSettings?.(settings);
    }

    if (!conv) {
      this.host.onStateChanged();
      if (configId === "model") {
        void this.refreshDraftConfigOptionsForModel(pid, value);
      }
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

    const conn = this.connections.get(conv.providerId);
    if (conv.agentSessionId && conn) {
      const updated = await conn.setConfigOption(conv.agentSessionId, configId, value);
      if (updated.length > 0) {
        this.applyConfigOptionsToConv(conv, updated);
      }
    }
    await this.repository?.saveConversation(conv);
    this.host.onStateChanged();
  }

  respondToPermission(requestId: string, optionId: string): void {
    for (const [convId, msgs] of this.messagesByConv.entries()) {
      for (const msg of msgs) {
        const perm = msg.permissions?.find((p) => p.requestId === requestId);
        if (perm) {
          const conv = this.conversations.find((c) => c.id === convId);
          const conn = conv ? this.connections.get(conv.providerId) : undefined;
          if (!conn) return;

          const numericId = /^\d+$/.test(requestId) ? Number(requestId) : requestId;
          conn.respondToPermission(numericId, optionId);

          perm.status = "resolved";
          perm.selectedOptionId = optionId;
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

  recordVaultMutation(
    mutation: VaultMutationRecord & { currentContent?: string }
  ): void {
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

    const { currentContent, ...storedMutation } = mutation;
    this.captureSnapshotForVaultPath(targetConv.id, lastAssistant, storedMutation.vaultPath);

    if (storedMutation.addedLines === undefined && storedMutation.removedLines === undefined) {
      const preSnap = lastAssistant.vaultSnapshots?.find(
        (s) => s.vaultPath === storedMutation.vaultPath
      );
      const preText = preSnap?.existedBefore ? (preSnap.previousContent ?? "") : "";
      if (storedMutation.action === "created" && currentContent !== undefined) {
        const stats = computeLineDiffStats("", currentContent);
        storedMutation.addedLines = stats.addedLines;
        storedMutation.removedLines = 0;
      } else if (storedMutation.action === "edited" && currentContent !== undefined) {
        const stats = computeLineDiffStats(preText, currentContent);
        storedMutation.addedLines = stats.addedLines;
        storedMutation.removedLines = stats.removedLines;
      } else if (storedMutation.action === "deleted" && preSnap?.existedBefore && preSnap.previousContent !== undefined) {
        const stats = computeLineDiffStats(preSnap.previousContent, "");
        storedMutation.addedLines = 0;
        storedMutation.removedLines = stats.removedLines;
      }
    }

    lastAssistant.vaultMutations = lastAssistant.vaultMutations ?? [];
    lastAssistant.vaultMutations.push(storedMutation);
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
    for (const unsub of this.unsubEventsByProvider.values()) {
      unsub();
    }
    this.unsubEventsByProvider.clear();
    for (const conn of this.connections.values()) {
      await conn.close();
    }
    this.connections.clear();
    await this.processManager.stopAll();
    this.sessionToConvId.clear();
  }

  private async ensureConnection(providerId: string, workingDirectory: string): Promise<AgentConnection> {
    const existing = this.connections.get(providerId);
    if (existing) return existing;

    const inflight = this.connectingPromises.get(providerId);
    if (inflight) return inflight;

    const promise = (async () => {
      const provider = this.registry.get(providerId);
      if (!provider) {
        throw new Error(`Provider ${providerId} is not registered.`);
      }
      const profile = this.getProviderSettings(providerId);
      const displayName = profile.displayName?.trim() || provider.displayName;
      const conn = await provider.start({
        id: "default",
        providerId,
        displayName,
        executablePath: profile.executablePath,
        args: profile.args,
        allowNpxFallback: profile.allowNpxFallback,
        workingDirectory
      });
      const initRes = await conn.initialize();
      if (initRes.agentCapabilities) {
        this.capabilitiesByProvider.set(providerId, initRes.agentCapabilities);
      }
      const unsub = conn.onEvent((ev) => this.handleAgentEvent(providerId, conn.displayName, ev));
      this.unsubEventsByProvider.set(providerId, unsub);
      this.connections.set(providerId, conn);
      return conn;
    })();

    this.connectingPromises.set(providerId, promise);
    try {
      return await promise;
    } finally {
      this.connectingPromises.delete(providerId);
    }
  }

  private async tryResumeSession(conv: Conversation): Promise<void> {
    if (!conv.agentSessionId) return;
    const inflight = this.resumingPromises.get(conv.id);
    if (inflight) return inflight;

    const promise = (async () => {
      try {
        const pid = conv.providerId || "antigravity";
        const cwd = conv.workingDirectory || this.host.getVaultRootPath();
        const conn = await this.ensureConnection(pid, cwd);
        const res = await conn.resumeSession(conv.agentSessionId!, cwd);
        this.sessionToConvId.set(conv.agentSessionId!, conv.id);
        conv.resumeWarning = undefined;

        const savedModel = conv.modelId;
        const savedThought = conv.thoughtLevel;
        const savedMode = conv.modeId;

        const extracted = extractSessionConfigOptions(res);
        if (extracted.length > 0) {
          this.applyConfigOptionsToConv(conv, extracted);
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
    this.updateProviderConfigCache(conv.providerId || "antigravity", options);

    for (const opt of mapped) {
      if (opt.id === "model") conv.modelId = opt.currentValue;
      if (opt.id === "thought_level") conv.thoughtLevel = opt.currentValue;
      if (opt.id === "mode") conv.modeId = opt.currentValue;
    }
  }

  private updateProviderConfigCache(
    providerId: string,
    options: Array<SessionConfigOption | AcpConfigOption>
  ): void {
    const mapped: SessionConfigOption[] = options.map((c) => ({
      id: c.id,
      name: c.name,
      category: c.category,
      currentValue: c.currentValue,
      options: c.options
    }));
    this.configOptionsByProvider.set(providerId, mapped);
    const settings = this.host.getSettings();
    settings.cachedConfigOptionsByProvider = settings.cachedConfigOptionsByProvider ?? {};
    settings.cachedConfigOptionsByProvider[providerId] = mapped;
    if (providerId === "antigravity") {
      settings.cachedConfigOptions = mapped;
    }
    void this.host.saveSettings?.(settings);
  }

  private async refreshDraftConfigOptionsForModel(providerId: string, modelValue: string): Promise<void> {
    try {
      const settings = this.host.getSettings();
      const cwd = settings.defaultWorkingDirectory || this.host.getVaultRootPath();
      const conn = await this.ensureConnection(providerId, cwd);
      const probe = await conn.createSession({ cwd });
      try {
        const updated = await conn.setConfigOption(probe.sessionId, "model", modelValue);
        if (updated.length > 0) {
          this.updateProviderConfigCache(providerId, updated);
          this.host.onStateChanged();
        }
      } finally {
        try {
          await conn.closeSession(probe.sessionId);
        } catch {
          // Provider may not implement session/close.
        }
      }
    } catch (err) {
      this.diagnostics.log(
        "warn",
        "DraftConfigRefresh",
        `Could not refresh config options for ${providerId}/${modelValue}: ${String(err)}`
      );
    }
  }

  private handleAgentEvent(providerId: string, providerDisplayName: string, ev: MappedAgentEvent): void {
    if (ev.type === "available_commands") {
      this.slashCommandsByProvider.set(providerId, ev.commands);
      const settings = this.host.getSettings();
      settings.cachedSlashCommandsByProvider = settings.cachedSlashCommandsByProvider ?? {};
      settings.cachedSlashCommandsByProvider[providerId] = ev.commands;
      if (providerId === "antigravity") {
        settings.cachedSlashCommands = ev.commands;
      }
      void this.host.saveSettings?.(settings);
      const mappedConvId = this.sessionToConvId.get(ev.sessionId);
      if (mappedConvId) {
        this.slashCommandsByConv.set(mappedConvId, ev.commands);
      }
      return;
    }

    if (ev.type === "config_options") {
      if (this.initializingSessions.has(ev.sessionId)) {
        return;
      }
      this.updateProviderConfigCache(providerId, ev.configOptions);
      const mappedConvId = this.sessionToConvId.get(ev.sessionId);
      if (mappedConvId) {
        this.configOptionsByConv.set(mappedConvId, ev.configOptions);
      }
      this.host.onStateChanged();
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
          providerName: providerDisplayName,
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
