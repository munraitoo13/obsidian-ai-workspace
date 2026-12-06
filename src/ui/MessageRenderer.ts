import { App, Component, MarkdownRenderer, Menu, Notice, setIcon } from "obsidian";
import { extractModifiedVaultNotes, summarizeTouchedNotes } from "../context/SessionNotesTracker";
import { ChatMessage, PermissionPromptItem, PlanStepItem, ToolCallItem } from "../types/domain";
import { ConfirmModal } from "./ConfirmModal";

export interface MessageRenderCallbacks {
  onRespondPermission: (requestId: string, optionId: string) => void;
  onForkMessage?: (messageId: string) => void;
  canFork?: () => boolean;
  onUndoToMessage?: (messageId: string, revertVaultChanges: boolean) => void;
  getVaultRootPath: () => string;
}

function formatRelativeTimestamp(timestamp: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

function formatFullTimestamp(timestamp: number): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit"
  }).format(new Date(timestamp));
}

export class MessageRenderer {
  private readonly app: App;
  private readonly component: Component;
  private readonly callbacks: MessageRenderCallbacks;
  private openDiffMenu: { msgId: string; menu: Menu } | null = null;
  private justClosedDiffMsgId: string | null = null;

  constructor(app: App, component: Component, callbacks: MessageRenderCallbacks) {
    this.app = app;
    this.component = component;
    this.callbacks = callbacks;
  }

  async renderMessage(container: HTMLElement, msg: ChatMessage): Promise<HTMLElement> {
    const msgEl = container.createDiv({
      cls: `oaiw-msg oaiw-msg-${msg.role}`,
      attr: { "data-msg-id": msg.id }
    });
    msgEl.addEventListener("contextmenu", (event) => {
      const selectedText = window.getSelection()?.toString() ?? "";
      if (!selectedText && !msg.text.trim()) return;

      const menu = new Menu();
      if (selectedText) {
        menu.addItem((item) =>
          item
            .setTitle("Copy")
            .setIcon("copy")
            .onClick(async () => {
              await navigator.clipboard.writeText(selectedText);
            })
        );
      }
      if (msg.text.trim()) {
        menu.addItem((item) =>
          item
            .setTitle("Copy message")
            .setIcon("clipboard")
            .onClick(async () => {
              await navigator.clipboard.writeText(msg.text);
              new Notice("Message copied to clipboard.");
            })
        );
      }
      menu.showAtMouseEvent(event);
    });
    await this.renderMessageContents(msgEl, msg);
    return msgEl;
  }

  async updateMessageElement(msgEl: HTMLElement, msg: ChatMessage): Promise<void> {
    msgEl.empty();
    await this.renderMessageContents(msgEl, msg);
  }

  private async renderMessageContents(msgEl: HTMLElement, msg: ChatMessage): Promise<void> {
    if (msg.attachments && msg.attachments.length > 0) {
      const attRow = msgEl.createDiv({ cls: "oaiw-msg-attachments" });
      for (const att of msg.attachments) {
        const chip = attRow.createDiv({ cls: "oaiw-att-chip" });
        if (att.kind === "image" && att.previewDataUrl) {
          chip.createEl("img", {
            cls: "oaiw-att-thumb",
            attr: { src: att.previewDataUrl, alt: att.name }
          });
        }
        chip.createSpan({ text: att.name });
      }
    }

    const hasTools = Boolean(msg.toolCalls && msg.toolCalls.length > 0);
    const hasSteps = Boolean(msg.planSteps && msg.planSteps.length > 0);
    if (msg.role === "assistant" && (hasTools || hasSteps)) {
      this.renderWorkedGroup(msgEl, msg);
    }

    if (msg.text.trim().length > 0) {
      if (msg.role === "assistant") {
        const mdEl = msgEl.createDiv({ cls: "oaiw-msg-markdown markdown-rendered" });
        await MarkdownRenderer.render(this.app, msg.text, mdEl, "", this.component);
        this.enhanceCodeBlocks(mdEl);
      } else {
        msgEl.createDiv({ cls: "oaiw-msg-text", text: msg.text });
      }
    }

    if (msg.permissions && msg.permissions.length > 0) {
      for (const perm of msg.permissions) {
        this.renderPermissionCard(msgEl, perm);
      }
    }

    if (msg.errorText) {
      msgEl.createDiv({ cls: "oaiw-msg-error", text: msg.errorText });
    }

    if (msg.role === "user") {
      this.renderUserFooterActions(msgEl, msg);
    }

    if (msg.role === "assistant" && msg.text.trim().length > 0) {
      this.renderFooterActions(msgEl, msg);
    }
  }

  private renderWorkedGroup(container: HTMLElement, msg: ChatMessage): void {
    const details = container.createEl("details", { cls: "oaiw-worked-group" });
    const summary = details.createEl("summary", { cls: "oaiw-worked-summary" });

    const labelText = this.formatWorkedLabel(msg);
    summary.createSpan({ cls: "oaiw-worked-label", text: labelText });

    const steps = msg.planSteps ?? [];
    if (steps.length > 0) {
      const doneCount = steps.filter((s) => s.status === "completed").length;
      summary.createSpan({
        cls: "oaiw-worked-steps-badge",
        text: `· ${doneCount}/${steps.length} steps`
      });
    }

    const body = details.createDiv({ cls: "oaiw-worked-body" });

    if (steps.length > 0) {
      this.renderPlanSteps(body, steps);
    }

    if (msg.toolCalls && msg.toolCalls.length > 0) {
      const toolsWrap = body.createDiv({ cls: "oaiw-tools-list" });
      for (const tool of msg.toolCalls) {
        this.renderToolCard(toolsWrap, tool);
      }
    }
  }

  private formatWorkedLabel(msg: ChatMessage): string {
    const tools = msg.toolCalls ?? [];
    const anyRunning = tools.some((t) => t.status === "pending" || t.status === "in_progress");
    if (!msg.completedAt && anyRunning) {
      return "Working...";
    }
    const start = msg.startedAt ?? msg.createdAt;
    const end = msg.completedAt ?? Date.now();
    const diffSec = Math.max(1, Math.round((end - start) / 1000));
    if (diffSec < 60) {
      return `Worked for ${diffSec}s`;
    }
    const mins = Math.floor(diffSec / 60);
    const secs = diffSec % 60;
    return secs > 0 ? `Worked for ${mins}m ${secs}s` : `Worked for ${mins}m`;
  }

  private renderPlanSteps(container: HTMLElement, steps: PlanStepItem[]): void {
    const box = container.createDiv({ cls: "oaiw-plan-steps" });
    for (const step of steps) {
      const row = box.createDiv({ cls: `oaiw-plan-step is-${step.status}` });
      const iconEl = row.createSpan({ cls: "oaiw-plan-step-icon" });
      setIcon(
        iconEl,
        step.status === "completed" ? "check-circle-2" : step.status === "in_progress" ? "loader" : "circle"
      );
      row.createSpan({ cls: "oaiw-plan-step-text", text: step.content });
    }
  }

  private renderUserFooterActions(msgEl: HTMLElement, msg: ChatMessage): void {
    const actions = msgEl.createDiv({ cls: "oaiw-msg-actions is-user" });

    actions.createSpan({
      cls: "oaiw-msg-time",
      text: formatRelativeTimestamp(msg.createdAt),
      attr: { "aria-label": formatFullTimestamp(msg.createdAt) }
    });

    if (msg.text.trim().length > 0) {
      const copyBtn = actions.createEl("button", {
        type: "button",
        cls: "clickable-icon oaiw-msg-copy-btn",
        attr: { "aria-label": "Copy message" }
      });
      setIcon(copyBtn, "copy");
      copyBtn.addEventListener("click", () => {
        void navigator.clipboard.writeText(msg.text).then(() => {
          new Notice("Message copied to clipboard.");
        });
      });
    }

    if (this.callbacks.onUndoToMessage) {
      const undoBtn = actions.createEl("button", {
        type: "button",
        cls: "clickable-icon oaiw-msg-undo-btn",
        attr: { "aria-label": "Undo to this point" }
      });
      setIcon(undoBtn, "undo-2");
      undoBtn.addEventListener("click", () => {
        new ConfirmModal(this.app, {
          title: "Undo to this point?",
          message:
            "This removes this message and all later replies from the chat, and restores its text in the composer. Changes outside the Vault or terminal side effects are not reverted.",
          confirmLabel: "Undo",
          checkbox: {
            label: "Also revert Vault note changes from these turns",
            defaultChecked: true
          },
          onConfirm: (revertVaultChanges) => this.callbacks.onUndoToMessage?.(msg.id, revertVaultChanges)
        }).open();
      });
    }
  }

  private renderFooterActions(msgEl: HTMLElement, msg: ChatMessage): void {
    const actions = msgEl.createDiv({ cls: "oaiw-msg-actions" });

    const copyBtn = actions.createEl("button", {
      type: "button",
      cls: "clickable-icon oaiw-msg-copy-btn",
      attr: { "aria-label": "Copy message" }
    });
    setIcon(copyBtn, "copy");
    copyBtn.addEventListener("click", () => {
      void navigator.clipboard.writeText(msg.text).then(() => {
        new Notice("Message copied to clipboard.");
      });
    });

    if (this.callbacks.onForkMessage && (this.callbacks.canFork?.() ?? true)) {
      const forkBtn = actions.createEl("button", {
        type: "button",
        cls: "clickable-icon oaiw-msg-fork-btn",
        attr: { "aria-label": "Fork conversation" }
      });
      setIcon(forkBtn, "git-branch");
      forkBtn.addEventListener("click", () => {
        this.callbacks.onForkMessage?.(msg.id);
      });
    }

    const touched = extractModifiedVaultNotes(
      [msg],
      this.callbacks.getVaultRootPath(),
      this.app.vault.configDir
    );
    if (touched.length > 0) {
      const summary = summarizeTouchedNotes(touched);
      const diffBtn = actions.createEl("button", {
        type: "button",
        cls: "oaiw-msg-diff-btn",
        attr: {
          "aria-expanded": "false",
          "aria-haspopup": "menu",
          "aria-label": "Modified files in this turn"
        }
      });
      diffBtn.createSpan({
        text: summary.fileCount === 1 ? "1 file" : `${summary.fileCount} files`
      });
      if (summary.totalAdded > 0) {
        diffBtn.createSpan({ cls: "oaiw-diff-stat-add", text: `+${summary.totalAdded}` });
      }
      if (summary.totalRemoved > 0) {
        diffBtn.createSpan({ cls: "oaiw-diff-stat-del", text: `-${summary.totalRemoved}` });
      }
      const chev = diffBtn.createSpan({ cls: "oaiw-msg-diff-chevron" });
      setIcon(chev, "chevron-down");

      diffBtn.addEventListener("pointerdown", () => {
        if (this.openDiffMenu?.msgId === msg.id) {
          this.justClosedDiffMsgId = msg.id;
          this.openDiffMenu.menu.hide();
        }
      });

      diffBtn.addEventListener("click", () => {
        if (this.justClosedDiffMsgId === msg.id) {
          this.justClosedDiffMsgId = null;
          return;
        }

        const menu = new Menu();
        this.openDiffMenu = { msgId: msg.id, menu };
        diffBtn.addClass("is-open");
        diffBtn.setAttr("aria-expanded", "true");

        for (const note of touched) {
          const slashIdx = note.vaultPath.lastIndexOf("/");
          const fileName = slashIdx >= 0 ? note.vaultPath.slice(slashIdx + 1) : note.vaultPath;
          const parentDir = slashIdx >= 0 ? note.vaultPath.slice(0, slashIdx) : "";

          menu.addItem((item) => {
            item.setIcon("file-text").setTitle(fileName);
            if (note.action !== "deleted") {
              item.onClick(() => {
                void this.app.workspace.openLinkText(note.vaultPath, "", false);
              });
            } else {
              item.setDisabled(true);
            }

            const dom = (item as unknown as { dom?: HTMLElement }).dom;
            if (dom) {
              dom.addClass("oaiw-diff-menu-item");
              if (parentDir) {
                const titleEl = dom.querySelector(".menu-item-title");
                titleEl?.createSpan({ cls: "oaiw-diff-menu-dir", text: ` ${parentDir}` });
              }
              const stats = dom.createSpan({ cls: "oaiw-diff-row-stats" });
              stats.createSpan({ cls: "oaiw-diff-stat-add", text: `+${note.addedLines}` });
              stats.createSpan({ cls: "oaiw-diff-stat-del", text: `-${note.removedLines}` });
            }
          });
        }

        menu.addSeparator();
        menu.addItem((item) => {
          item.setIcon("sigma").setTitle("Total").setDisabled(true);
          const dom = (item as unknown as { dom?: HTMLElement }).dom;
          if (dom) {
            dom.addClass("oaiw-diff-menu-total");
            const stats = dom.createSpan({ cls: "oaiw-diff-row-stats" });
            stats.createSpan({ cls: "oaiw-diff-stat-add", text: `+${summary.totalAdded}` });
            stats.createSpan({ cls: "oaiw-diff-stat-del", text: `-${summary.totalRemoved}` });
          }
        });

        menu.onHide(() => {
          if (this.openDiffMenu?.menu === menu) {
            this.openDiffMenu = null;
          }
          diffBtn.removeClass("is-open");
          diffBtn.setAttr("aria-expanded", "false");
        });

        const rect = diffBtn.getBoundingClientRect();
        menu.showAtPosition({ x: rect.left, y: rect.bottom + 6 });
        const menuEl = (menu as unknown as { dom?: HTMLElement }).dom;
        if (menuEl) {
          const menuRect = menuEl.getBoundingClientRect();
          if (rect.bottom + 6 + menuRect.height > window.innerHeight - 8) {
            menuEl.style.top = `${Math.max(8, rect.top - menuRect.height - 6)}px`;
          } else {
            menuEl.style.top = `${rect.bottom + 6}px`;
          }
        }
      });
    }

    const ts = msg.completedAt ?? msg.createdAt;
    actions.createSpan({
      cls: "oaiw-msg-time",
      text: formatRelativeTimestamp(ts),
      attr: { "aria-label": formatFullTimestamp(ts) }
    });
  }

  private renderToolCard(container: HTMLElement, tool: ToolCallItem): void {
    const details = container.createEl("details", { cls: "oaiw-tool-activity" });
    const summary = details.createEl("summary", { cls: "oaiw-tool-activity-summary" });
    const cleanTitle = tool.title.replace(/\\"/g, '"').replace(/\s+/g, " ").trim();
    const isRunning = tool.status === "pending" || tool.status === "in_progress";
    const isFailed = tool.status === "failed";

    const label = isRunning
      ? `${cleanTitle}...`
      : isFailed
        ? `Failed: ${cleanTitle}`
        : cleanTitle;

    summary.createSpan({
      cls: `oaiw-tool-activity-text ${isFailed ? "is-failed" : ""}`,
      text: label
    });
    if (tool.locations && tool.locations.length > 0) {
      const missingFromTitle = tool.locations.filter((loc) => {
        const base = loc.split(/[\\/]/).pop() ?? loc;
        return !cleanTitle.includes(base);
      });
      if (missingFromTitle.length > 0) {
        summary.createSpan({ cls: "oaiw-tool-activity-loc", text: `(${missingFromTitle.join(", ")})` });
      }
    }

    const body = details.createDiv({ cls: "oaiw-tool-body" });
    if (tool.rawInput) {
      body.createEl("pre", { cls: "oaiw-tool-pre", text: tool.rawInput });
    }
    if (tool.diffText) {
      body.createEl("pre", { cls: "oaiw-tool-diff", text: tool.diffText });
    }
    if (tool.outputText) {
      body.createEl("pre", { cls: "oaiw-tool-pre", text: tool.outputText });
    }
    if (!tool.rawInput && !tool.diffText && !tool.outputText) {
      body.createSpan({ cls: "oaiw-muted", text: "No additional details." });
    }
  }

  private renderPermissionCard(container: HTMLElement, perm: PermissionPromptItem): void {
    const card = container.createDiv({
      cls: `oaiw-permission-card is-${perm.status}`
    });
    const header = card.createDiv({ cls: "oaiw-permission-header" });
    header.createSpan({ cls: "oaiw-permission-badge", text: `${perm.providerName} permission` });
    header.createSpan({ cls: "oaiw-permission-title", text: perm.title });

    if (perm.detail) {
      card.createEl("pre", { cls: "oaiw-permission-detail", text: perm.detail });
    }

    const actions = card.createDiv({ cls: "oaiw-permission-actions" });
    if (perm.status === "pending") {
      for (const opt of perm.options) {
        const isReject = opt.kind?.startsWith("reject");
        const btn = actions.createEl("button", {
          cls: isReject ? "oaiw-perm-reject-btn" : "mod-cta oaiw-perm-allow-btn",
          text: opt.name
        });
        btn.addEventListener("click", () => {
          this.callbacks.onRespondPermission(perm.requestId, opt.optionId);
        });
      }
    } else {
      const chosen = perm.options.find((o) => o.optionId === perm.selectedOptionId);
      actions.createSpan({
        cls: "oaiw-muted",
        text: chosen ? `Decision: ${chosen.name}` : `Decision: ${perm.status}`
      });
    }
  }

  private enhanceCodeBlocks(container: HTMLElement): void {
    const pres = container.querySelectorAll("pre");
    pres.forEach((pre) => {
      const btn = pre.createEl("button", {
        cls: "oaiw-code-copy-btn",
        text: "Copy"
      });
      btn.addEventListener("click", () => {
        const code = pre.querySelector("code")?.textContent ?? pre.textContent ?? "";
        void navigator.clipboard.writeText(code).then(() => {
          btn.setText("Copied");
          window.setTimeout(() => btn.setText("Copy"), 1500);
        });
      });
    });
  }
}
