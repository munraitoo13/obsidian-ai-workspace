import { ItemView, WorkspaceLeaf } from "obsidian";
import {
  AttachmentRecord,
  ChatMessage,
  Conversation,
  SessionConfigOption,
  SlashCommandItem
} from "../types/domain";
import { ComposerComponent } from "./ComposerComponent";
import { MessageRenderer } from "./MessageRenderer";

export const VIEW_TYPE_CHAT_WORKSPACE = "obsidian-ai-workspace-chat";

export interface ChatWorkspaceCallbacks {
  getActiveConversation: () => Conversation | null;
  getMessages: (conversationId: string) => ChatMessage[];
  getConfigOptions: (conversationId: string) => SessionConfigOption[];
  getSlashCommands: (conversationId: string | null) => SlashCommandItem[];
  onSendMessage: (text: string, attachments: AttachmentRecord[]) => Promise<void>;
  onCancelTurn: () => Promise<void>;
  onConfigChange: (configId: string, value: string) => Promise<void>;
  onRespondPermission: (requestId: string, optionId: string) => void;
  onOpenVaultContext: (insertCallback: (mentionText: string, attachment?: AttachmentRecord) => void) => void;
  onAttachFiles: (files: FileList) => Promise<AttachmentRecord[]>;
  onPasteImage: (file: File) => Promise<AttachmentRecord | null>;
}

export class ChatWorkspaceView extends ItemView {
  private readonly callbacks: ChatWorkspaceCallbacks;
  private readonly renderer: MessageRenderer;
  private readonly composer: ComposerComponent;

  private headerEl: HTMLElement | null = null;
  private bodyEl: HTMLElement | null = null;
  private messagesEl: HTMLElement | null = null;
  private composerEl: HTMLElement | null = null;
  private renderedConvId: string | null = null;
  private renderedCount = 0;

  constructor(leaf: WorkspaceLeaf, callbacks: ChatWorkspaceCallbacks) {
    super(leaf);
    this.callbacks = callbacks;
    this.renderer = new MessageRenderer(this.app, this, {
      onRespondPermission: (requestId, optionId) => this.callbacks.onRespondPermission(requestId, optionId)
    });
    this.composer = new ComposerComponent({
      onSend: (text, attachments) => this.callbacks.onSendMessage(text, attachments),
      onCancel: () => this.callbacks.onCancelTurn(),
      onOpenVaultContext: (cb) => this.callbacks.onOpenVaultContext(cb),
      onAttachFiles: (files) => this.callbacks.onAttachFiles(files),
      onPasteImage: (file) => this.callbacks.onPasteImage(file),
      getSlashCommands: () => this.callbacks.getSlashCommands(this.callbacks.getActiveConversation()?.id ?? null)
    });
  }

  getViewType(): string {
    return VIEW_TYPE_CHAT_WORKSPACE;
  }

  getDisplayText(): string {
    return "AI Workspace Chat";
  }

  getIcon(): string {
    return "message-square";
  }

  async onOpen(): Promise<void> {
    const root = this.contentEl;
    root.empty();
    root.addClass("oaiw-workspace");

    this.headerEl = root.createDiv({ cls: "oaiw-workspace-header" });
    this.bodyEl = root.createDiv({ cls: "oaiw-workspace-body" });
    await this.render();
  }

  async render(): Promise<void> {
    if (!this.headerEl || !this.bodyEl) return;

    const conv = this.callbacks.getActiveConversation();
    const messages = conv ? this.callbacks.getMessages(conv.id) : [];
    const isRunning =
      conv?.status === "connecting" ||
      conv?.status === "thinking" ||
      conv?.status === "running_tools";

    this.renderHeader(conv);

    if (!conv || messages.length === 0) {
      this.renderedConvId = conv?.id ?? null;
      this.renderedCount = 0;
      this.messagesEl = null;
      this.bodyEl.empty();
      this.bodyEl.addClass("is-empty-state");

      const center = this.bodyEl.createDiv({ cls: "oaiw-empty-center" });
      center.createEl("h2", { cls: "oaiw-empty-title", text: "What would you like to work on?" });
      center.createEl("p", {
        cls: "oaiw-empty-subtitle",
        text: "Connected via Agent Client Protocol (ACP). Use @ for vault context or / for commands."
      });
      this.composerEl = center.createDiv({ cls: "oaiw-composer-wrap" });
      this.composer.render(this.composerEl, false);
      return;
    }

    const needsFullRebuild =
      this.renderedConvId !== conv.id ||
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

      this.composerEl = this.bodyEl.createDiv({ cls: "oaiw-composer-wrap is-bottom" });
      this.composer.render(this.composerEl, isRunning);
      this.scrollToBottom();
    } else if (this.composerEl) {
      this.composer.render(this.composerEl, isRunning);
    }
  }

  async updateStreamingMessage(conversationId: string, message: ChatMessage): Promise<void> {
    if (this.renderedConvId !== conversationId || !this.messagesEl) return;
    const wasNearBottom = this.isNearBottom();
    const target = this.messagesEl.querySelector(`[data-msg-id="${message.id}"]`) as HTMLElement | null;
    if (target) {
      await this.renderer.updateMessageElement(target, message);
    } else {
      await this.renderer.renderMessage(this.messagesEl, message);
    }
    if (wasNearBottom) {
      this.scrollToBottom();
    }
  }

  private renderHeader(conv: Conversation | null): void {
    if (!this.headerEl) return;
    this.headerEl.empty();

    const left = this.headerEl.createDiv({ cls: "oaiw-header-left" });
    left.createSpan({
      cls: "oaiw-header-title",
      text: conv ? conv.title : "New conversation"
    });
    left.createSpan({
      cls: "oaiw-badge",
      text: "Antigravity (ACP)"
    });
    if (conv) {
      left.createSpan({
        cls: `oaiw-status-pill is-${conv.status}`,
        text: conv.status.replace("_", " ")
      });
    }

    const right = this.headerEl.createDiv({ cls: "oaiw-header-right" });
    if (conv) {
      const options = this.callbacks.getConfigOptions(conv.id);
      for (const opt of options) {
        const select = right.createEl("select", {
          cls: "dropdown oaiw-header-select",
          attr: { "aria-label": opt.name, title: opt.name }
        });
        for (const choice of opt.options) {
          const optionEl = select.createEl("option", { value: choice.value, text: choice.name });
          if (choice.value === opt.currentValue) {
            optionEl.selected = true;
          }
        }
        select.addEventListener("change", () => {
          void this.callbacks.onConfigChange(opt.id, select.value);
        });
      }
    }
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
    this.contentEl.empty();
  }
}
