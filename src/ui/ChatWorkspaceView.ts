import { ItemView, WorkspaceLeaf, setIcon } from "obsidian";
import { extractModifiedVaultNotes, summarizeTouchedNotes } from "../context/SessionNotesTracker";
import {
  AttachmentRecord,
  ChatMessage,
  Conversation,
  ProviderId,
  SessionConfigOption
} from "../types/domain";
import { ComposerComponent } from "./ComposerComponent";
import { MessageRenderer } from "./MessageRenderer";

export const VIEW_TYPE_CHAT_WORKSPACE = "ai-workspace-chat";

export interface ChatWorkspaceCallbacks {
  getActiveConversation: () => Conversation | null;
  getMessages: (conversationId: string) => ChatMessage[];
  getConfigOptions: (conversationId: string | null) => SessionConfigOption[];
  getAvailableProviders: () => Array<{ id: ProviderId; displayName: string }>;
  getActiveProviderId: (conversationId: string | null) => ProviderId;
  onSelectDraftProvider: (providerId: ProviderId) => void;
  canForkConversation: (conversationId: string | null) => boolean;
  isLoadingProviderOptions?: (conversationId: string | null) => boolean;
  getVaultRootPath: () => string;
  onSendMessage: (text: string, attachments: AttachmentRecord[]) => Promise<void>;
  onCancelTurn: () => Promise<void>;
  onConfigChange: (configId: string, value: string) => Promise<void>;
  onRespondPermission: (requestId: string, optionId: string) => void;
  onForkMessage: (conversationId: string, messageId: string) => void;
  onUndoToMessage: (
    conversationId: string,
    messageId: string,
    revertVaultChanges: boolean
  ) => Promise<string | null>;
  onOpenVaultContext: (insertCallback: (mentionText: string, attachment?: AttachmentRecord) => void) => void;
  onOpenSlashCommand: (insertCallback: (commandText: string) => void) => void;
  onAttachFiles: (files: FileList) => Promise<AttachmentRecord[]>;
  onPasteImage: (file: File) => Promise<AttachmentRecord | null>;
}

export class ChatWorkspaceView extends ItemView {
  private readonly callbacks: ChatWorkspaceCallbacks;
  private readonly renderer: MessageRenderer;
  private readonly composer: ComposerComponent;

  private bodyEl: HTMLElement | null = null;
  private messagesEl: HTMLElement | null = null;
  private composerEl: HTMLElement | null = null;
  private touchedNotesEl: HTMLElement | null = null;
  private renderedConvId: string | null = null;
  private renderedCount = 0;
  private notesExpanded = false;

  constructor(leaf: WorkspaceLeaf, callbacks: ChatWorkspaceCallbacks) {
    super(leaf);
    this.callbacks = callbacks;
    this.renderer = new MessageRenderer(this.app, this, {
      onRespondPermission: (requestId, optionId) => this.callbacks.onRespondPermission(requestId, optionId),
      onForkMessage: (messageId) => {
        const conv = this.callbacks.getActiveConversation();
        if (conv) {
          this.callbacks.onForkMessage(conv.id, messageId);
        }
      },
      canFork: () => this.callbacks.canForkConversation(this.callbacks.getActiveConversation()?.id ?? null),
      onUndoToMessage: (messageId, revertVaultChanges) => {
        const conv = this.callbacks.getActiveConversation();
        if (!conv) return;
        void this.callbacks.onUndoToMessage(conv.id, messageId, revertVaultChanges).then((restored) => {
          if (restored !== null) {
            this.composer.setText(restored);
          }
        });
      },
      getVaultRootPath: () => this.callbacks.getVaultRootPath()
    });
    this.composer = new ComposerComponent({
      onSend: (text, attachments) => this.callbacks.onSendMessage(text, attachments),
      onCancel: () => this.callbacks.onCancelTurn(),
      onOpenVaultContext: (cb) => this.callbacks.onOpenVaultContext(cb),
      onOpenSlashCommand: (cb) => this.callbacks.onOpenSlashCommand(cb),
      onAttachFiles: (files) => this.callbacks.onAttachFiles(files),
      onPasteImage: (file) => this.callbacks.onPasteImage(file),
      getConfigOptions: () => this.callbacks.getConfigOptions(this.callbacks.getActiveConversation()?.id ?? null),
      onConfigChange: (configId, value) => this.callbacks.onConfigChange(configId, value),
      getAvailableProviders: () => this.callbacks.getAvailableProviders(),
      getActiveProviderId: () =>
        this.callbacks.getActiveProviderId(this.callbacks.getActiveConversation()?.id ?? null),
      canSwitchProvider: () => {
        const conv = this.callbacks.getActiveConversation();
        if (!conv) return true;
        return this.callbacks.getMessages(conv.id).length === 0;
      },
      onSelectProvider: (providerId) => this.callbacks.onSelectDraftProvider(providerId),
      isLoadingOptions: () =>
        this.callbacks.isLoadingProviderOptions?.(this.callbacks.getActiveConversation()?.id ?? null) ??
        false
    });
  }

  getViewType(): string {
    return VIEW_TYPE_CHAT_WORKSPACE;
  }

  getDisplayText(): string {
    return this.callbacks.getActiveConversation()?.title || "New conversation";
  }

  getIcon(): string {
    return "message-square";
  }

  async onOpen(): Promise<void> {
    const root = this.contentEl;
    root.empty();
    root.addClass("oaiw-workspace");

    this.bodyEl = root.createDiv({ cls: "oaiw-workspace-body" });
    await this.render();
  }

  async render(): Promise<void> {
    if (!this.bodyEl) return;

    this.syncTabTitle();

    const conv = this.callbacks.getActiveConversation();
    const messages = conv ? this.callbacks.getMessages(conv.id) : [];
    const isRunning =
      conv?.status === "connecting" ||
      conv?.status === "thinking" ||
      conv?.status === "running_tools";

    if (!conv || messages.length === 0) {
      this.renderedConvId = conv?.id ?? null;
      this.renderedCount = 0;
      this.notesExpanded = false;
      this.messagesEl = null;
      this.touchedNotesEl = null;
      this.bodyEl.empty();
      this.bodyEl.addClass("is-empty-state");

      const center = this.bodyEl.createDiv({ cls: "oaiw-empty-center" });
      center.createEl("h2", { cls: "oaiw-empty-title", text: "What would you like to work on?" });
      center.createEl("p", {
        cls: "oaiw-empty-subtitle",
        text: "Connected via Agent Client Protocol (ACP). Type @ for vault context or / for commands."
      });
      this.composerEl = center.createDiv({ cls: "oaiw-composer-wrap" });
      this.composer.render(this.composerEl, false);
      return;
    }

    const switchedConv = this.renderedConvId !== conv.id;
    if (switchedConv) {
      this.notesExpanded = false;
    }

    const needsFullRebuild =
      switchedConv ||
      this.messagesEl === null ||
      this.renderedCount !== messages.length;

    if (needsFullRebuild) {
      this.renderedConvId = conv.id;
      this.renderedCount = messages.length;
      this.bodyEl.empty();
      this.bodyEl.removeClass("is-empty-state");

      if (conv.resumeWarning) {
        this.bodyEl.createDiv({ cls: "oaiw-resume-banner", text: conv.resumeWarning });
      }

      this.messagesEl = this.bodyEl.createDiv({ cls: "oaiw-messages-scroll" });
      for (const msg of messages) {
        await this.renderer.renderMessage(this.messagesEl, msg);
      }

      const bottomWrap = this.bodyEl.createDiv({ cls: "oaiw-composer-wrap is-bottom" });
      this.touchedNotesEl = bottomWrap.createDiv({ cls: "oaiw-touched-notes-wrap" });
      this.renderTouchedNotes(messages);
      this.composerEl = bottomWrap.createDiv({ cls: "oaiw-composer-box-host" });
      this.composer.render(this.composerEl, isRunning);
      this.scrollToBottom();
    } else {
      this.renderTouchedNotes(messages);
      if (this.composerEl) {
        this.composer.render(this.composerEl, isRunning);
      }
    }
  }

  async updateStreamingMessage(conversationId: string, message: ChatMessage): Promise<void> {
    if (this.renderedConvId !== conversationId || !this.messagesEl) return;
    const wasNearBottom = this.isNearBottom();
    const target = this.messagesEl.querySelector<HTMLElement>(`[data-msg-id="${message.id}"]`);
    if (target) {
      await this.renderer.updateMessageElement(target, message);
    } else {
      await this.renderer.renderMessage(this.messagesEl, message);
    }
    this.renderTouchedNotes(this.callbacks.getMessages(conversationId));
    if (wasNearBottom) {
      this.scrollToBottom();
    }
  }

  private renderTouchedNotes(messages: ChatMessage[]): void {
    if (!this.touchedNotesEl) return;
    this.touchedNotesEl.empty();

    const notes = extractModifiedVaultNotes(
      messages,
      this.callbacks.getVaultRootPath(),
      this.app.vault.configDir
    );
    if (notes.length === 0) {
      this.touchedNotesEl.addClass("is-hidden");
      return;
    }

    this.touchedNotesEl.removeClass("is-hidden");

    const summary = summarizeTouchedNotes(notes);
    if (this.notesExpanded) {
      const panel = this.touchedNotesEl.createDiv({ cls: "oaiw-touched-notes-panel" });
      for (const note of notes) {
        const slashIdx = note.vaultPath.lastIndexOf("/");
        const fileName = slashIdx >= 0 ? note.vaultPath.slice(slashIdx + 1) : note.vaultPath;
        const parentDir = slashIdx >= 0 ? note.vaultPath.slice(0, slashIdx) : "";

        const row = panel.createDiv({
          cls: `oaiw-file-row ${note.action === "deleted" ? "is-deleted" : ""}`,
          attr: note.action === "deleted" ? {} : { role: "button", tabindex: "0" }
        });
        const iconEl = row.createSpan({ cls: "oaiw-file-row-icon" });
        setIcon(iconEl, "file-text");
        row.createSpan({ cls: "oaiw-file-row-name", text: fileName });
        if (parentDir) {
          row.createSpan({ cls: "oaiw-file-row-dir", text: parentDir });
        }

        const statsWrap = row.createSpan({ cls: "oaiw-diff-row-stats" });
        statsWrap.createSpan({ cls: "oaiw-diff-stat-add", text: `+${note.addedLines}` });
        statsWrap.createSpan({ cls: "oaiw-diff-stat-del", text: `-${note.removedLines}` });

        if (note.action !== "deleted") {
          row.addEventListener("click", () => {
            void this.app.workspace.openLinkText(note.vaultPath, "", false);
          });
          row.addEventListener("keydown", (e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              void this.app.workspace.openLinkText(note.vaultPath, "", false);
            }
          });
        }
      }

      panel.createDiv({ cls: "oaiw-touched-notes-divider" });
      const totalRow = panel.createDiv({ cls: "oaiw-file-row is-total" });
      const totalIcon = totalRow.createSpan({ cls: "oaiw-file-row-icon" });
      setIcon(totalIcon, "sigma");
      totalRow.createSpan({ cls: "oaiw-file-row-name", text: "Total" });
      const totalStats = totalRow.createSpan({ cls: "oaiw-diff-row-stats" });
      totalStats.createSpan({ cls: "oaiw-diff-stat-add", text: `+${summary.totalAdded}` });
      totalStats.createSpan({ cls: "oaiw-diff-stat-del", text: `-${summary.totalRemoved}` });
    }
    const label = summary.fileCount === 1 ? "1 note changed" : `${summary.fileCount} notes changed`;
    const pill = this.touchedNotesEl.createEl("button", {
      type: "button",
      cls: `oaiw-touched-notes-pill ${this.notesExpanded ? "is-open" : ""}`,
      attr: { "aria-expanded": this.notesExpanded ? "true" : "false" }
    });
    const iconSpan = pill.createSpan({ cls: "oaiw-touched-notes-icon" });
    setIcon(iconSpan, "file-diff");
    pill.createSpan({ text: label });
    const chevronSpan = pill.createSpan({ cls: "oaiw-touched-notes-chevron" });
    setIcon(chevronSpan, "chevron-up");

    pill.addEventListener("click", () => {
      this.notesExpanded = !this.notesExpanded;
      this.renderTouchedNotes(this.callbacks.getMessages(this.renderedConvId ?? ""));
    });
  }

  private syncTabTitle(): void {
    (this.leaf as unknown as { updateHeader?: () => void }).updateHeader?.();
  }

  private isNearBottom(): boolean {
    if (!this.messagesEl) return true;
    const threshold = 80;
    return this.messagesEl.scrollHeight - this.messagesEl.scrollTop - this.messagesEl.clientHeight <= threshold;
  }

  private scrollToBottom(): void {
    if (!this.messagesEl) return;
    this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
  }

  async onClose(): Promise<void> {
    this.composer.closeMenus();
    this.contentEl.empty();
  }
}
