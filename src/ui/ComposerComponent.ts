import { setIcon } from "obsidian";
import { AttachmentRecord, SlashCommandItem } from "../types/domain";

export interface ComposerCallbacks {
  onSend: (text: string, attachments: AttachmentRecord[]) => Promise<void>;
  onCancel: () => Promise<void>;
  onOpenVaultContext: (insertCallback: (mentionText: string, attachment?: AttachmentRecord) => void) => void;
  onAttachFiles: (files: FileList) => Promise<AttachmentRecord[]>;
  onPasteImage: (file: File) => Promise<AttachmentRecord | null>;
  getSlashCommands: () => SlashCommandItem[];
}

export class ComposerComponent {
  private readonly callbacks: ComposerCallbacks;
  private attachments: AttachmentRecord[] = [];
  private textareaEl: HTMLTextAreaElement | null = null;
  private chipsEl: HTMLElement | null = null;
  private slashMenuEl: HTMLElement | null = null;
  private sendOnEnter = true;

  constructor(callbacks: ComposerCallbacks, sendOnEnter = true) {
    this.callbacks = callbacks;
    this.sendOnEnter = sendOnEnter;
  }

  render(container: HTMLElement, isRunning: boolean): void {
    container.empty();
    const box = container.createDiv({ cls: "oaiw-composer-box" });

    this.chipsEl = box.createDiv({ cls: "oaiw-composer-chips" });
    this.renderChips();

    const textarea = box.createEl("textarea", {
      cls: "oaiw-composer-input",
      attr: {
        rows: "2",
        placeholder: "Ask Antigravity anything... (@ for vault context, / for commands)"
      }
    });
    this.textareaEl = textarea;

    this.slashMenuEl = box.createDiv({ cls: "oaiw-slash-menu is-hidden" });

    const fileInput = box.createEl("input", {
      type: "file",
      cls: "oaiw-hidden-file-input",
      attr: { multiple: "true" }
    });
    fileInput.addEventListener("change", async () => {
      if (fileInput.files && fileInput.files.length > 0) {
        const added = await this.callbacks.onAttachFiles(fileInput.files);
        this.attachments.push(...added);
        this.renderChips();
        fileInput.value = "";
      }
    });

    const toolbar = box.createDiv({ cls: "oaiw-composer-toolbar" });
    const leftTools = toolbar.createDiv({ cls: "oaiw-composer-tools-left" });

    const attachBtn = leftTools.createEl("button", {
      cls: "clickable-icon oaiw-icon-btn",
      attr: { "aria-label": "Attach file", title: "Attach file" }
    });
    setIcon(attachBtn, "paperclip");
    attachBtn.addEventListener("click", () => fileInput.click());

    const contextBtn = leftTools.createEl("button", {
      cls: "clickable-icon oaiw-icon-btn",
      attr: { "aria-label": "Add vault context (@)", title: "Add vault context (@)" }
    });
    setIcon(contextBtn, "at-sign");
    contextBtn.addEventListener("click", () => this.triggerVaultContext());

    const rightTools = toolbar.createDiv({ cls: "oaiw-composer-tools-right" });
    if (isRunning) {
      const stopBtn = rightTools.createEl("button", {
        cls: "oaiw-stop-btn",
        attr: { "aria-label": "Stop generation" }
      });
      setIcon(stopBtn, "square");
      stopBtn.createSpan({ text: "Stop" });
      stopBtn.addEventListener("click", () => void this.callbacks.onCancel());
    } else {
      const sendBtn = rightTools.createEl("button", {
        cls: "mod-cta oaiw-send-btn",
        attr: { "aria-label": "Send message" }
      });
      setIcon(sendBtn, "arrow-up");
      sendBtn.addEventListener("click", () => void this.submit());
    }

    textarea.addEventListener("input", () => {
      textarea.style.height = "auto";
      textarea.style.height = `${Math.min(textarea.scrollHeight, 220)}px`;
      this.updateSlashMenu();
    });

    textarea.addEventListener("keydown", (event) => {
      if (event.key === "@" && !event.ctrlKey && !event.metaKey) {
        // Let @ insert or open context picker on Ctrl+@ / button; keep typing natural if user types @word
      }
      if (this.sendOnEnter && event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        void this.submit();
      }
    });

    textarea.addEventListener("paste", async (event) => {
      const items = event.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            event.preventDefault();
            const att = await this.callbacks.onPasteImage(file);
            if (att) {
              this.attachments.push(att);
              this.renderChips();
            }
          }
        }
      }
    });
  }

  private triggerVaultContext(): void {
    this.callbacks.onOpenVaultContext((mentionText, attachment) => {
      if (this.textareaEl) {
        const prefix = this.textareaEl.value && !this.textareaEl.value.endsWith(" ") ? " " : "";
        this.textareaEl.value += `${prefix}${mentionText} `;
        this.textareaEl.focus();
      }
      if (attachment) {
        this.attachments.push(attachment);
        this.renderChips();
      }
    });
  }

  private updateSlashMenu(): void {
    if (!this.textareaEl || !this.slashMenuEl) return;
    const val = this.textareaEl.value;
    if (!val.startsWith("/") || val.includes(" ")) {
      this.slashMenuEl.addClass("is-hidden");
      this.slashMenuEl.empty();
      return;
    }

    const query = val.slice(1).toLowerCase();
    const commands = this.callbacks
      .getSlashCommands()
      .filter((c) => c.name.toLowerCase().includes(query))
      .slice(0, 8);

    if (commands.length === 0) {
      this.slashMenuEl.addClass("is-hidden");
      this.slashMenuEl.empty();
      return;
    }

    this.slashMenuEl.removeClass("is-hidden");
    this.slashMenuEl.empty();
    for (const cmd of commands) {
      const row = this.slashMenuEl.createDiv({ cls: "oaiw-slash-item" });
      row.createSpan({ cls: "oaiw-slash-name", text: `/${cmd.name}` });
      row.createSpan({ cls: "oaiw-slash-desc", text: cmd.description });
      row.addEventListener("click", () => {
        if (this.textareaEl) {
          this.textareaEl.value = `/${cmd.name} `;
          this.textareaEl.focus();
        }
        this.slashMenuEl?.addClass("is-hidden");
      });
    }
  }

  private renderChips(): void {
    if (!this.chipsEl) return;
    this.chipsEl.empty();
    if (this.attachments.length === 0) {
      this.chipsEl.addClass("is-hidden");
      return;
    }
    this.chipsEl.removeClass("is-hidden");
    for (const att of this.attachments) {
      const chip = this.chipsEl.createDiv({ cls: "oaiw-att-chip" });
      chip.createSpan({ text: att.name });
      const removeBtn = chip.createEl("button", {
        cls: "clickable-icon oaiw-chip-remove",
        text: "×",
        attr: { "aria-label": `Remove ${att.name}` }
      });
      removeBtn.addEventListener("click", () => {
        this.attachments = this.attachments.filter((a) => a.id !== att.id);
        this.renderChips();
      });
    }
  }

  private async submit(): Promise<void> {
    if (!this.textareaEl) return;
    const text = this.textareaEl.value.trim();
    if (!text && this.attachments.length === 0) return;
    const toSend = [...this.attachments];
    this.textareaEl.value = "";
    this.textareaEl.style.height = "auto";
    this.attachments = [];
    this.renderChips();
    this.slashMenuEl?.addClass("is-hidden");
    await this.callbacks.onSend(text, toSend);
  }
}
