import { FileSystemAdapter, Notice, Plugin, TFile, WorkspaceLeaf, setIcon } from "obsidian";
import path from "path";
import { ProcessManager } from "./acp/ProcessManager";
import { AttachmentService } from "./context/AttachmentService";
import { ExclusionMatcher } from "./context/ExclusionMatcher";
import { InstructionResolver } from "./context/InstructionResolver";
import { ConversationRepository } from "./persistence/ConversationRepository";
import { WorkspaceDatabase } from "./persistence/Database";
import { createBuiltInProviders } from "./providers/GenericAcpProvider";
import { ProviderRegistry } from "./providers/ProviderRegistry";
import { DiagnosticsService } from "./services/DiagnosticsService";
import { WorkspaceController } from "./services/WorkspaceController";
import { DEFAULT_PROVIDERS, DEFAULT_SETTINGS, PluginSettings, ProviderId } from "./types/domain";
import { AgentSidebarView, VIEW_TYPE_AGENT_SIDEBAR } from "./ui/AgentSidebarView";
import { ChatWorkspaceView, VIEW_TYPE_CHAT_WORKSPACE } from "./ui/ChatWorkspaceView";
import { ExcludedFoldersModal } from "./ui/ExcludedFoldersModal";
import { WorkspaceSettingsTab } from "./ui/SettingsTab";
import { SlashCommandModal } from "./ui/SlashCommandModal";
import { VaultContextModal } from "./ui/VaultContextModal";

export default class ObsidianAiWorkspacePlugin extends Plugin {
  settings: PluginSettings = { ...DEFAULT_SETTINGS };
  private diagnostics!: DiagnosticsService;
  private processManager!: ProcessManager;
  private registry!: ProviderRegistry;
  private database!: WorkspaceDatabase;
  private repository!: ConversationRepository;
  private attachmentService!: AttachmentService;
  private instructionResolver!: InstructionResolver;
  private controller!: WorkspaceController;

  async onload(): Promise<void> {
    await this.loadSettings();

    this.diagnostics = new DiagnosticsService();
    this.processManager = new ProcessManager(this.diagnostics);
    this.registry = new ProviderRegistry();
    for (const provider of createBuiltInProviders(this.processManager, this.diagnostics)) {
      this.registry.register(provider);
    }
    this.instructionResolver = new InstructionResolver();

    const pluginDir = this.getPluginDirPath();
    const dbPath = path.join(pluginDir, "data", "workspace.sqlite");
    const wasmPath = path.join(pluginDir, "sql-wasm.wasm");
    const tmpAttachDir = path.join(pluginDir, "data", "tmp-attachments");

    this.attachmentService = new AttachmentService(tmpAttachDir);
    void this.attachmentService.cleanupOldTempFiles(this.settings.retentionDays);

    this.database = new WorkspaceDatabase(dbPath, wasmPath, this.diagnostics);
    await this.database.open();
    this.repository = new ConversationRepository(this.database);

    this.controller = new WorkspaceController(
      this.registry,
      this.processManager,
      this.diagnostics,
      {
        getSettings: () => this.settings,
        saveSettings: async (s) => {
          this.settings = s;
          await this.saveSettings();
        },
        getVaultRootPath: () => this.getVaultRootPath(),
        buildPromptBlocks: (text, attachments) =>
          this.attachmentService.buildPromptBlocks(text, attachments),
        resolveSystemPromptAppend: async (cwd) => {
          const matcher = new ExclusionMatcher(this.getEffectiveExclusions());
          const resolved = await this.instructionResolver.resolve({
            vaultRoot: this.getVaultRootPath(),
            workingDirectory: cwd,
            instructionFilenames: this.settings.instructionFilenames,
            profileInstructions: this.settings.profileInstructions,
            exclusionMatcher: matcher
          });
          for (const src of resolved.sources) {
            this.diagnostics.log(
              "info",
              "Instructions",
              `Active (${src.level}): ${src.label} [autoLoaded=${src.autoLoadedByRuntime}]`
            );
          }
          return resolved.systemPromptAppend;
        },
        capturePreTurnVaultState: async () => {
          const matcher = new ExclusionMatcher(this.getEffectiveExclusions());
          const configPrefix = `${this.app.vault.configDir}/`;
          const map = new Map<string, string>();
          for (const file of this.app.vault.getMarkdownFiles()) {
            if (file.path.startsWith(configPrefix) || matcher.isExcluded(file.path)) continue;
            if (file.stat.size > 256 * 1024) continue;
            try {
              map.set(file.path, await this.app.vault.cachedRead(file));
            } catch {
              // Skip unreadable file.
            }
          }
          return map;
        },
        revertVaultSnapshots: async (snapshots) => {
          let reverted = 0;
          for (const snap of snapshots) {
            try {
              const existing = this.app.vault.getAbstractFileByPath(snap.vaultPath);
              if (!snap.existedBefore) {
                if (existing instanceof TFile) {
                  await this.app.fileManager.trashFile(existing);
                  reverted++;
                }
              } else if (snap.previousContent !== undefined) {
                if (existing instanceof TFile) {
                  await this.app.vault.modify(existing, snap.previousContent);
                  reverted++;
                } else if (!existing) {
                  const dir = path.dirname(snap.vaultPath);
                  if (dir && dir !== "." && !this.app.vault.getAbstractFileByPath(dir)) {
                    await this.app.vault.createFolder(dir).catch(() => undefined);
                  }
                  await this.app.vault.create(snap.vaultPath, snap.previousContent);
                  reverted++;
                }
              }
            } catch (err) {
              this.diagnostics.log("warn", "VaultRollback", `Failed to revert ${snap.vaultPath}: ${String(err)}`);
            }
          }
          return reverted;
        },
        onStateChanged: () => this.refreshViews(),
        onMessageUpdated: (convId, message) => {
          for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_CHAT_WORKSPACE)) {
            if (leaf.view instanceof ChatWorkspaceView) {
              void leaf.view.updateStreamingMessage(convId, message);
            }
          }
        }
      },
      this.repository
    );

    const restored = this.repository.loadAll();
    this.controller.setConversations(restored.conversations, restored.messagesByConv);

    const targetId =
      this.settings.lastActiveConversationId === undefined
        ? restored.conversations.find((c) => !c.archived)?.id
        : this.settings.lastActiveConversationId;

    if (targetId && restored.conversations.some((c) => c.id === targetId)) {
      void this.controller.selectConversation(targetId);
    }

    this.registerView(
      VIEW_TYPE_AGENT_SIDEBAR,
      (leaf: WorkspaceLeaf) =>
        new AgentSidebarView(leaf, {
          getConversations: () => this.controller.getConversations(),
          getActiveConversationId: () => this.controller.getActiveConversationId(),
          onNewConversation: () => this.controller.startNewConversation(),
          onSelectConversation: (id) =>
            void this.controller.selectConversation(id).then(() => this.ensureChatView()),
          onRenameConversation: (id, title) => this.controller.renameConversation(id, title),
          onTogglePinConversation: (id) => this.controller.togglePinConversation(id),
          canForkConversation: (id) => this.controller.supportsFork(id),
          onForkConversation: (id) => void this.controller.forkConversation(id).then(() => this.ensureChatView()),
          onArchiveConversation: (id) => this.controller.archiveConversation(id),
          onDeleteConversation: (id) => this.controller.deleteConversation(id),
          onExportConversation: (id) => {
            const conv = this.controller.getConversations().find((c) => c.id === id);
            if (!conv) return;
            const md = this.repository.exportAsMarkdown(conv, this.controller.getMessages(id));
            void navigator.clipboard.writeText(md).then(() => {
              new Notice("Conversation exported as Markdown to clipboard.");
            });
          },
          onOpenSettings: () => this.openPluginSettings()
        })
    );

    this.registerView(
      VIEW_TYPE_CHAT_WORKSPACE,
      (leaf: WorkspaceLeaf) =>
        new ChatWorkspaceView(leaf, {
          getActiveConversation: () => this.controller.getActiveConversation(),
          getMessages: (id) => this.controller.getMessages(id),
          getConfigOptions: (id) => this.controller.getConfigOptions(id),
          getAvailableProviders: () => this.controller.getAvailableProviders(),
          getActiveProviderId: (id) => this.controller.getActiveProviderId(id),
          onSelectDraftProvider: (providerId) => this.controller.setDraftProvider(providerId),
          canForkConversation: (id) => this.controller.supportsFork(id),
          isLoadingProviderOptions: (id) =>
            this.controller.isWarmingUp(this.controller.getActiveProviderId(id)),
          getVaultRootPath: () => this.getVaultRootPath(),
          onSendMessage: (text, attachments) => this.controller.sendMessage(text, attachments),
          onCancelTurn: () => this.controller.cancelActiveTurn(),
          onConfigChange: (configId, value) => this.controller.setConfigOption(configId, value),
          onRespondPermission: (requestId, optionId) =>
            this.controller.respondToPermission(requestId, optionId),
          onForkMessage: (convId, messageId) =>
            void this.controller.forkConversation(convId, messageId),
          onUndoToMessage: (convId, messageId, revertVaultChanges) =>
            this.controller.undoToMessage(convId, messageId, revertVaultChanges),
          onOpenSlashCommand: (insertCb) => {
            const convId = this.controller.getActiveConversationId();
            const cmds = this.controller.getSlashCommands(convId);
            if (cmds.length === 0) {
              const providerName = this.controller.getProviderDisplayName(
                this.controller.getActiveProviderId(convId)
              );
              new Notice(`No slash commands loaded yet. Connecting to ${providerName}...`);
              void this.controller.warmUp();
              return;
            }
            new SlashCommandModal(this.app, cmds, (cmd) => {
              insertCb(`/${cmd.name}`);
            }).open();
          },
          onOpenVaultContext: (insertCb) => {
            const matcher = new ExclusionMatcher(this.getEffectiveExclusions());
            new VaultContextModal(this.app, matcher, (file) => {
              const vaultRoot = this.getVaultRootPath();
              const fullPath = path.join(vaultRoot, file.path);
              if (!matcher.isSafePathInsideRoot(vaultRoot, fullPath)) {
                new Notice(`Path is excluded or outside vault: ${file.path}`);
                return;
              }
              if (file instanceof TFile) {
                const att = this.attachmentService.createVaultNoteAttachment(
                  file.path,
                  fullPath,
                  file.stat.size
                );
                insertCb(`@${file.path}`, att);
              } else {
                insertCb(`@${file.path}/`);
              }
            }).open();
          },
          onAttachFiles: (files) => this.attachmentService.handleSelectedFiles(files),
          onPasteImage: (file) => this.attachmentService.handlePastedImage(file)
        })
    );

    this.addRibbonIcon("bot", "Open AI Workspace", () => {
      void this.activateWorkspace();
    });

    this.addCommand({
      id: "open",
      name: "Open workspace",
      callback: () => {
        void this.activateWorkspace();
      }
    });

    this.addCommand({
      id: "new-conversation",
      name: "New conversation",
      callback: () => {
        const activeLeaf = this.app.workspace.getMostRecentLeaf();
        if (activeLeaf && activeLeaf.view.getViewType() === "empty") {
          void this.openNewConversationInLeaf(activeLeaf);
        } else {
          void this.activateWorkspace().then(() => this.controller.startNewConversation());
        }
      }
    });

    this.addSettingTab(
      new WorkspaceSettingsTab(this.app, this, {
        settings: this.settings,
        saveSettings: async () => {
          await this.saveSettings();
          void this.controller.refreshAvailableProviders();
        },
        detectAndTestConnection: (providerId?: ProviderId) =>
          this.controller.detectAndTestConnection(providerId),
        getDiagnosticsSummary: () => this.diagnostics.formatSummary(),
        clearLogs: () => this.diagnostics.clear(),
        getDatabasePath: () => this.database.getDbPath(),
        exportDatabaseBackup: async () => {
          const dest = `${this.database.getDbPath()}.backup-${Date.now()}.sqlite`;
          await this.database.exportBackup(dest);
          new Notice(`Backup saved to ${dest}`);
          return dest;
        },
        clearAllData: async () => {
          await this.database.clearAll();
          this.controller.setConversations([], new Map());
          new Notice("All workspace conversations cleared.");
        }
      })
    );

    this.registerEvent(
      this.app.workspace.on("layout-change", () => this.injectEmptyTabAction())
    );
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", () => this.injectEmptyTabAction())
    );
    const configPrefix = `${this.app.vault.configDir}/`;
    const recordWithContent = (file: TFile, action: "created" | "edited") => {
      const ts = Date.now();
      if (file.stat.size <= 256 * 1024) {
        void this.app.vault
          .cachedRead(file)
          .then((currentContent) => {
            this.controller.recordVaultMutation({
              vaultPath: file.path,
              action,
              timestamp: ts,
              currentContent
            });
          })
          .catch(() => {
            this.controller.recordVaultMutation({
              vaultPath: file.path,
              action,
              timestamp: ts
            });
          });
      } else {
        this.controller.recordVaultMutation({
          vaultPath: file.path,
          action,
          timestamp: ts
        });
      }
    };

    this.registerEvent(
      this.app.vault.on("create", (file) => {
        if (file instanceof TFile && !file.path.startsWith(configPrefix)) {
          recordWithContent(file, "created");
        }
      })
    );
    this.registerEvent(
      this.app.vault.on("modify", (file) => {
        if (file instanceof TFile && !file.path.startsWith(configPrefix)) {
          recordWithContent(file, "edited");
        }
      })
    );
    this.registerEvent(
      this.app.vault.on("delete", (file) => {
        if (file instanceof TFile && !file.path.startsWith(configPrefix)) {
          this.controller.recordVaultMutation({
            vaultPath: file.path,
            action: "deleted",
            timestamp: Date.now()
          });
        }
      })
    );
    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        if (file instanceof TFile) {
          if (!oldPath.startsWith(configPrefix)) {
            this.controller.recordVaultMutation({
              vaultPath: oldPath,
              action: "deleted",
              timestamp: Date.now()
            });
          }
          if (!file.path.startsWith(configPrefix)) {
            recordWithContent(file, "created");
          }
        }
      })
    );
    this.app.workspace.onLayoutReady(() => this.injectEmptyTabAction());
    void this.controller.refreshAvailableProviders();
  }

  onunload(): void {
    document.querySelectorAll(".oaiw-empty-tab-action").forEach((el) => el.remove());
    void this.controller.closeAll();
    this.database.close();
  }

  private async openNewConversationInLeaf(leaf: WorkspaceLeaf): Promise<void> {
    this.controller.startNewConversation();
    await this.ensureSidebarView();
    await leaf.setViewState({ type: VIEW_TYPE_CHAT_WORKSPACE, active: true });
    await this.app.workspace.revealLeaf(leaf);
    void this.controller.warmUp();
  }

  private injectEmptyTabAction(): void {
    for (const leaf of this.app.workspace.getLeavesOfType("empty")) {
      const actionList = leaf.view.containerEl.querySelector(".empty-state-action-list");
      if (!actionList || actionList.querySelector(".oaiw-empty-tab-action")) {
        continue;
      }

      const firstAction = actionList.firstElementChild as HTMLElement | null;
      if (!firstAction) continue;

      const btn = firstAction.cloneNode(true) as HTMLElement;
      btn.addClass("oaiw-empty-tab-action");
      btn.setAttribute("aria-label", "New conversation");

      const svgEl = btn.querySelector("svg");
      const iconParent = svgEl?.parentElement;
      if (iconParent) {
        iconParent.empty();
        setIcon(iconParent, "bot");
      }

      const walker = document.createTreeWalker(btn, NodeFilter.SHOW_TEXT);
      const textNodes: Text[] = [];
      let node = walker.nextNode();
      while (node) {
        if (node.textContent && node.textContent.trim().length > 0) {
          textNodes.push(node as Text);
        }
        node = walker.nextNode();
      }
      if (textNodes[0]) {
        textNodes[0].textContent = "New conversation";
      }
      if (textNodes[1]) {
        textNodes[1].textContent = "";
      }

      firstAction.insertAdjacentElement("afterend", btn);

      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        void this.openNewConversationInLeaf(leaf);
      });
      btn.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          e.stopPropagation();
          void this.openNewConversationInLeaf(leaf);
        }
      });
    }
  }

  async activateWorkspace(): Promise<void> {
    await this.ensureSidebarView();
    await this.ensureChatView();
    void this.controller.refreshAvailableProviders();
    void this.controller.warmUp();

    if (!this.settings.exclusionsPrompted) {
      new ExcludedFoldersModal(this.app, this.settings.excludedPaths, async (next) => {
        this.settings.excludedPaths = next;
        this.settings.exclusionsPrompted = true;
        await this.saveSettings();
      }).open();
    }
  }

  private getVaultRootPath(): string {
    const adapter = this.app.vault.adapter;
    if (adapter instanceof FileSystemAdapter) {
      return adapter.getBasePath();
    }
    return process.cwd();
  }

  private getPluginDirPath(): string {
    const vaultRoot = this.getVaultRootPath();
    return path.join(vaultRoot, this.app.vault.configDir, "plugins", this.manifest.id);
  }

  private getEffectiveExclusions(): string[] {
    const pluginExclusion = `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
    return [...this.settings.excludedPaths, pluginExclusion];
  }

  private async ensureSidebarView(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_AGENT_SIDEBAR);
    if (existing.length > 0) {
      await this.app.workspace.revealLeaf(existing[0]!);
      return;
    }
    const leaf = this.app.workspace.getLeftLeaf(false);
    if (leaf) {
      await leaf.setViewState({ type: VIEW_TYPE_AGENT_SIDEBAR, active: true });
      await this.app.workspace.revealLeaf(leaf);
    }
  }

  private async ensureChatView(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_CHAT_WORKSPACE);
    if (existing.length > 0) {
      await this.app.workspace.revealLeaf(existing[0]!);
      return;
    }
    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.setViewState({ type: VIEW_TYPE_CHAT_WORKSPACE, active: true });
    await this.app.workspace.revealLeaf(leaf);
  }

  private refreshViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_AGENT_SIDEBAR)) {
      if (leaf.view instanceof AgentSidebarView) {
        leaf.view.renderList();
      }
    }
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_CHAT_WORKSPACE)) {
      if (leaf.view instanceof ChatWorkspaceView) {
        void leaf.view.render();
      }
    }
  }

  private openPluginSettings(): void {
    const appAny = this.app as unknown as {
      setting?: { open: () => void; openTabById: (id: string) => void };
    };
    appAny.setting?.open();
    appAny.setting?.openTabById(this.manifest.id);
  }

  async loadSettings(): Promise<void> {
    const loaded = (await this.loadData()) as Partial<PluginSettings> | null;
    this.settings = Object.assign({}, DEFAULT_SETTINGS, loaded ?? {});
    const mergedProviders = {
      antigravity: { ...DEFAULT_PROVIDERS.antigravity },
      "claude-code": { ...DEFAULT_PROVIDERS["claude-code"] },
      codex: { ...DEFAULT_PROVIDERS.codex },
      opencode: { ...DEFAULT_PROVIDERS.opencode },
      custom: { ...DEFAULT_PROVIDERS.custom }
    };
    if (loaded?.providers) {
      for (const pid of Object.keys(mergedProviders) as ProviderId[]) {
        if (loaded.providers[pid]) {
          mergedProviders[pid] = {
            ...mergedProviders[pid],
            ...loaded.providers[pid]
          };
        }
      }
    }
    if (!mergedProviders.antigravity.executablePath && this.settings.antigravityPath) {
      mergedProviders.antigravity.executablePath = this.settings.antigravityPath;
    }
    if (
      (!loaded?.providers?.antigravity?.args || loaded.providers.antigravity.args.length === 0) &&
      this.settings.antigravityArgs.length > 0
    ) {
      mergedProviders.antigravity.args = [...this.settings.antigravityArgs];
    }
    this.settings.providers = mergedProviders;
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }
}
