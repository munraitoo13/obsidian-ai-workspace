import { ItemView, Menu, WorkspaceLeaf, setIcon } from "obsidian";
import { Conversation } from "../types/domain";
import { ConfirmModal } from "./ConfirmModal";
import { InputModal } from "./InputModal";

export const VIEW_TYPE_AGENT_SIDEBAR = "ai-workspace-sidebar";

export interface SidebarCallbacks {
  getConversations: () => Conversation[];
  getActiveConversationId: () => string | null;
  onNewConversation: () => void;
  onSelectConversation: (conversationId: string) => void;
  onRenameConversation: (conversationId: string, newTitle: string) => void;
  onTogglePinConversation: (conversationId: string) => void;
  canForkConversation?: (conversationId: string) => boolean;
  onForkConversation: (conversationId: string) => void;
  onArchiveConversation: (conversationId: string) => void;
  onDeleteConversation: (conversationId: string) => void;
  onExportConversation: (conversationId: string) => void;
  onOpenSettings: () => void;
}

export class AgentSidebarView extends ItemView {
  private readonly callbacks: SidebarCallbacks;
  private searchQuery = "";
  private showArchived = false;
  private listEl: HTMLElement | null = null;
  private activeMenu: { convId: string; menu: Menu } | null = null;
  private justClosedConvId: string | null = null;

  constructor(leaf: WorkspaceLeaf, callbacks: SidebarCallbacks) {
    super(leaf);
    this.callbacks = callbacks;
  }

  getViewType(): string {
    return VIEW_TYPE_AGENT_SIDEBAR;
  }

  getDisplayText(): string {
    return "AI Workspace";
  }

  getIcon(): string {
    return "bot";
  }

  async onOpen(): Promise<void> {
    const root = this.contentEl;
    root.empty();
    root.addClass("oaiw-sidebar");

    const topBar = root.createDiv({ cls: "oaiw-sidebar-header" });
    const newBtn = topBar.createEl("button", {
      type: "button",
      cls: "oaiw-new-chat-btn mod-cta",
      attr: { "aria-label": "New conversation" }
    });
    const iconSpan = newBtn.createSpan({ cls: "oaiw-btn-icon" });
    setIcon(iconSpan, "plus");
    newBtn.createSpan({ text: "New conversation" });
    newBtn.addEventListener("click", () => this.callbacks.onNewConversation());

    const archiveBtn = topBar.createEl("button", {
      type: "button",
      cls: "clickable-icon oaiw-icon-btn oaiw-archive-toggle",
      attr: { "aria-label": "Show archived conversations", "aria-pressed": "false" }
    });
    setIcon(archiveBtn, "archive");
    archiveBtn.addEventListener("click", () => {
      this.showArchived = !this.showArchived;
      archiveBtn.toggleClass("is-active", this.showArchived);
      archiveBtn.setAttr("aria-pressed", this.showArchived ? "true" : "false");
      archiveBtn.setAttr(
        "aria-label",
        this.showArchived ? "Show active conversations" : "Show archived conversations"
      );
      this.renderList();
    });

    const settingsBtn = topBar.createEl("button", {
      type: "button",
      cls: "clickable-icon oaiw-icon-btn",
      attr: { "aria-label": "Workspace settings" }
    });
    setIcon(settingsBtn, "settings");
    settingsBtn.addEventListener("click", () => this.callbacks.onOpenSettings());

    const searchWrap = root.createDiv({ cls: "oaiw-sidebar-search" });
    const searchInput = searchWrap.createEl("input", {
      type: "search",
      placeholder: "Search conversations...",
      cls: "oaiw-search-input"
    });
    searchInput.addEventListener("input", () => {
      this.searchQuery = searchInput.value.trim().toLowerCase();
      this.renderList();
    });

    this.listEl = root.createDiv({ cls: "oaiw-conversation-list" });
    this.renderList();
  }

  renderList(): void {
    if (!this.listEl) return;
    this.listEl.empty();

    const activeId = this.callbacks.getActiveConversationId();
    const conversations = this.callbacks
      .getConversations()
      .filter((c) => c.archived === this.showArchived)
      .filter((c) => !this.searchQuery || c.title.toLowerCase().includes(this.searchQuery))
      .sort((a, b) => {
        const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
        if (pinDiff !== 0) return pinDiff;
        return b.updatedAt - a.updatedAt;
      });

    if (conversations.length === 0) {
      const empty = this.listEl.createDiv({ cls: "oaiw-sidebar-empty" });
      empty.setText(
        this.searchQuery
          ? "No matching conversations."
          : this.showArchived
            ? "No archived conversations."
            : "No conversations yet."
      );
      return;
    }

    for (const conv of conversations) {
      const item = this.listEl.createDiv({
        cls: `oaiw-conv-item ${conv.id === activeId ? "is-active" : ""}`,
        attr: { tabindex: "0", role: "button", "aria-label": conv.title }
      });

      const mainRow = item.createDiv({ cls: "oaiw-conv-title-row" });
      mainRow.createSpan({ cls: "oaiw-conv-title", text: conv.title || "Untitled conversation" });

      const rightIcons = mainRow.createDiv({ cls: "oaiw-conv-actions" });
      if (conv.status === "thinking" || conv.status === "running_tools") {
        rightIcons.createSpan({ cls: "oaiw-status-dot is-running", attr: { title: "Running" } });
      } else if (conv.status === "waiting_approval") {
        rightIcons.createSpan({ cls: "oaiw-status-dot is-waiting", attr: { title: "Needs approval" } });
      }

      if (conv.pinned) {
        const pinIcon = rightIcons.createSpan({ cls: "oaiw-conv-pin-icon", attr: { "aria-label": "Pinned" } });
        setIcon(pinIcon, "pin");
      }

      const moreBtn = rightIcons.createEl("button", {
        type: "button",
        cls: "clickable-icon oaiw-conv-more-btn",
        attr: { "aria-label": "Conversation options" }
      });
      setIcon(moreBtn, "more-horizontal");

      moreBtn.addEventListener("pointerdown", (e) => {
        e.stopPropagation();
        if (this.activeMenu?.convId === conv.id) {
          this.justClosedConvId = conv.id;
          this.activeMenu.menu.hide();
        }
      });

      moreBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (this.justClosedConvId === conv.id) {
          this.justClosedConvId = null;
          return;
        }
        const rect = moreBtn.getBoundingClientRect();
        this.openConversationMenu(conv, item, { position: { x: rect.left, y: rect.bottom + 4 } });
      });

      const metaRow = item.createDiv({ cls: "oaiw-conv-meta" });
      metaRow.createSpan({ text: conv.providerId === "antigravity" ? "Antigravity" : conv.providerId });
      metaRow.createSpan({ text: this.formatRelativeTime(conv.updatedAt) });

      item.addEventListener("click", () => this.callbacks.onSelectConversation(conv.id));
      item.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          this.callbacks.onSelectConversation(conv.id);
        }
      });

      item.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (this.activeMenu) {
          this.activeMenu.menu.hide();
        }
        this.openConversationMenu(conv, item, { mouseEvent: event });
      });
    }
  }

  private openConversationMenu(
    conv: Conversation,
    rowEl: HTMLElement,
    anchor: { mouseEvent?: MouseEvent; position?: { x: number; y: number } }
  ): void {
    const menu = new Menu();
    this.activeMenu = { convId: conv.id, menu };
    rowEl.addClass("is-menu-open");

    menu.addItem((m) =>
      m
        .setTitle(conv.pinned ? "Unpin" : "Pin")
        .setIcon("pin")
        .onClick(() => this.callbacks.onTogglePinConversation(conv.id))
    );
    menu.addItem((m) =>
      m
        .setTitle("Rename")
        .setIcon("pencil")
        .onClick(() => {
          new InputModal(this.app, {
            title: "Rename conversation",
            initialValue: conv.title,
            submitLabel: "Rename",
            onSubmit: (next) => this.callbacks.onRenameConversation(conv.id, next)
          }).open();
        })
    );
    if (this.callbacks.canForkConversation?.(conv.id) ?? true) {
      menu.addItem((m) =>
        m
          .setTitle("Fork")
          .setIcon("git-branch")
          .onClick(() => this.callbacks.onForkConversation(conv.id))
      );
    }
    menu.addItem((m) =>
      m
        .setTitle("Export to Markdown")
        .setIcon("file-text")
        .onClick(() => this.callbacks.onExportConversation(conv.id))
    );
    menu.addItem((m) =>
      m
        .setTitle(conv.archived ? "Unarchive" : "Archive")
        .setIcon("archive")
        .onClick(() => this.callbacks.onArchiveConversation(conv.id))
    );
    menu.addSeparator();
    menu.addItem((m) => {
      m
        .setTitle("Delete")
        .setIcon("trash")
        .onClick(() => {
          new ConfirmModal(this.app, {
            title: "Delete chat?",
            message: `This deletes "${conv.title || "Untitled conversation"}" and its messages from the local database.`,
            confirmLabel: "Delete",
            onConfirm: () => this.callbacks.onDeleteConversation(conv.id)
          }).open();
        });
      const dom = (m as unknown as { dom?: HTMLElement }).dom;
      dom?.addClass("oaiw-menu-danger");
    });

    menu.onHide(() => {
      if (this.activeMenu?.menu === menu) {
        this.activeMenu = null;
      }
      rowEl.removeClass("is-menu-open");
    });

    if (anchor.mouseEvent) {
      menu.showAtMouseEvent(anchor.mouseEvent);
    } else if (anchor.position) {
      menu.showAtPosition(anchor.position);
    }
  }

  private formatRelativeTime(timestamp: number): string {
    const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
    if (diffSec < 60) return "now";
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}h`;
    const diffDay = Math.floor(diffHr / 24);
    return `${diffDay}d`;
  }

  async onClose(): Promise<void> {
    this.activeMenu?.menu.hide();
    this.contentEl.empty();
  }
}
