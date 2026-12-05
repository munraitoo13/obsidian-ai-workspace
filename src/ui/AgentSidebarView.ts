import { ItemView, Menu, WorkspaceLeaf, setIcon } from "obsidian";
import { Conversation } from "../types/domain";

export const VIEW_TYPE_AGENT_SIDEBAR = "obsidian-ai-workspace-sidebar";

export interface SidebarCallbacks {
  getConversations: () => Conversation[];
  getActiveConversationId: () => string | null;
  onNewConversation: () => void;
  onSelectConversation: (conversationId: string) => void;
  onRenameConversation: (conversationId: string, newTitle: string) => void;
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
      cls: "oaiw-new-chat-btn mod-cta",
      attr: { "aria-label": "New conversation" }
    });
    const iconSpan = newBtn.createSpan({ cls: "oaiw-btn-icon" });
    setIcon(iconSpan, "plus");
    newBtn.createSpan({ text: "New conversation" });
    newBtn.addEventListener("click", () => this.callbacks.onNewConversation());

    const settingsBtn = topBar.createEl("button", {
      cls: "clickable-icon oaiw-icon-btn",
      attr: { "aria-label": "Workspace settings", title: "Settings" }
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

    const filterRow = root.createDiv({ cls: "oaiw-sidebar-filter" });
    const archiveToggle = filterRow.createEl("button", {
      cls: "oaiw-text-toggle",
      text: "Show archived"
    });
    archiveToggle.addEventListener("click", () => {
      this.showArchived = !this.showArchived;
      archiveToggle.setText(this.showArchived ? "Hide archived" : "Show archived");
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
      .filter((c) => (this.showArchived ? true : !c.archived))
      .filter((c) => !this.searchQuery || c.title.toLowerCase().includes(this.searchQuery));

    if (conversations.length === 0) {
      const empty = this.listEl.createDiv({ cls: "oaiw-sidebar-empty" });
      empty.setText(this.searchQuery ? "No matching conversations." : "No conversations yet.");
      return;
    }

    for (const conv of conversations) {
      const item = this.listEl.createDiv({
        cls: `oaiw-conv-item ${conv.id === activeId ? "is-active" : ""}`,
        attr: { tabindex: "0", role: "button", "aria-label": conv.title }
      });

      const mainRow = item.createDiv({ cls: "oaiw-conv-title-row" });
      mainRow.createSpan({ cls: "oaiw-conv-title", text: conv.title || "Untitled conversation" });
      if (conv.status === "thinking" || conv.status === "running_tools") {
        mainRow.createSpan({ cls: "oaiw-status-dot is-running", attr: { title: "Running" } });
      } else if (conv.status === "waiting_approval") {
        mainRow.createSpan({ cls: "oaiw-status-dot is-waiting", attr: { title: "Needs approval" } });
      }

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
        const menu = new Menu();
        menu.addItem((m) =>
          m
            .setTitle("Rename")
            .setIcon("pencil")
            .onClick(() => {
              const next = window.prompt("Rename conversation", conv.title);
              if (next && next.trim()) {
                this.callbacks.onRenameConversation(conv.id, next.trim());
              }
            })
        );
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
        menu.addItem((m) =>
          m
            .setTitle("Delete")
            .setIcon("trash")
            .onClick(() => this.callbacks.onDeleteConversation(conv.id))
        );
        menu.showAtMouseEvent(event);
      });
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
    this.contentEl.empty();
  }
}
