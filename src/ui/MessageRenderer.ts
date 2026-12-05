import { App, Component, MarkdownRenderer, Menu, Notice, setIcon } from "obsidian";
import { ChatMessage, PermissionPromptItem, ToolCallItem } from "../types/domain";

export interface MessageRenderCallbacks {
  onRespondPermission: (requestId: string, optionId: string) => void;
  onForkMessage?: (messageId: string) => void;
}

export class MessageRenderer {
  private readonly app: App;
  private readonly component: Component;
  private readonly callbacks: MessageRenderCallbacks;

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

    if (msg.toolCalls && msg.toolCalls.length > 0) {
      const toolsWrap = msgEl.createDiv({ cls: "oaiw-tools-list" });
      for (const tool of msg.toolCalls) {
        this.renderToolCard(toolsWrap, tool);
      }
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

    if (msg.role === "assistant" && msg.text.trim().length > 0) {
      const actions = msgEl.createDiv({ cls: "oaiw-msg-actions" });
      const copyBtn = actions.createEl("button", {
        type: "button",
        cls: "clickable-icon oaiw-msg-copy-btn",
        attr: { "aria-label": "Copy message", title: "Copy message" }
      });
      setIcon(copyBtn, "copy");
      copyBtn.addEventListener("click", async () => {
        await navigator.clipboard.writeText(msg.text);
        new Notice("Message copied to clipboard.");
      });

      if (this.callbacks.onForkMessage) {
        const forkBtn = actions.createEl("button", {
          type: "button",
          cls: "clickable-icon oaiw-msg-fork-btn",
          attr: { "aria-label": "Fork conversation", title: "Fork conversation" }
        });
        setIcon(forkBtn, "git-branch");
        forkBtn.addEventListener("click", () => {
          this.callbacks.onForkMessage?.(msg.id);
        });
      }
    }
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
      body.createEl("span", { cls: "oaiw-muted", text: "No additional details." });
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
      btn.addEventListener("click", async () => {
        const code = pre.querySelector("code")?.textContent ?? pre.textContent ?? "";
        await navigator.clipboard.writeText(code);
        btn.setText("Copied");
        setTimeout(() => btn.setText("Copy"), 1500);
      });
    });
  }
}
