import { setIcon } from "obsidian";
import { AttachmentRecord, SessionConfigOption } from "../types/domain";

export interface ComposerCallbacks {
  onSend: (text: string, attachments: AttachmentRecord[]) => Promise<void>;
  onCancel: () => Promise<void>;
  onOpenVaultContext: (insertCallback: (mentionText: string, attachment?: AttachmentRecord) => void) => void;
  onOpenSlashCommand: (insertCallback: (commandText: string) => void) => void;
  onAttachFiles: (files: FileList) => Promise<AttachmentRecord[]>;
  onPasteImage: (file: File) => Promise<AttachmentRecord | null>;
  getConfigOptions: () => SessionConfigOption[];
  onConfigChange: (configId: string, value: string) => Promise<void>;
}

export class ComposerComponent {
  private readonly callbacks: ComposerCallbacks;
  private attachments: AttachmentRecord[] = [];
  private textareaEl: HTMLTextAreaElement | null = null;
  private chipsEl: HTMLElement | null = null;
  private sendOnEnter = true;

  constructor(callbacks: ComposerCallbacks, sendOnEnter = true) {
    this.callbacks = callbacks;
    this.sendOnEnter = sendOnEnter;
  }

  render(container: HTMLElement, isRunning: boolean): void {
    const previousText = this.textareaEl?.value ?? "";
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
    if (previousText) {
      textarea.value = previousText;
    }
    this.textareaEl = textarea;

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

    const slashBtn = leftTools.createEl("button", {
      cls: "clickable-icon oaiw-icon-btn",
      attr: { "aria-label": "Insert slash command (/)", title: "Insert slash command (/)" }
    });
    setIcon(slashBtn, "slash");
    slashBtn.addEventListener("click", () => this.triggerSlashCommand());

    const configOptions = this.callbacks.getConfigOptions();
    if (configOptions.length > 0) {
      const pickersWrap = leftTools.createDiv({ cls: "oaiw-composer-pickers" });
      for (const opt of configOptions) {
        const select = pickersWrap.createEl("select", {
          cls: "oaiw-composer-select",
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
    });

    textarea.addEventListener("keydown", (event) => {
      if (event.key === "@" && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const pos = textarea.selectionStart ?? textarea.value.length;
        const prevChar = pos > 0 ? textarea.value[pos - 1] : "";
        if (pos === 0 || prevChar === " " || prevChar === "\n") {
          event.preventDefault();
          this.triggerVaultContext();
          return;
        }
      }

      if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const pos = textarea.selectionStart ?? textarea.value.length;
        if (pos === 0 && textarea.value.length === 0) {
          event.preventDefault();
          this.triggerSlashCommand();
          return;
        }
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

  private triggerSlashCommand(): void {
    this.callbacks.onOpenSlashCommand((commandText) => {
      if (this.textareaEl) {
        const prefix = this.textareaEl.value && !this.textareaEl.value.endsWith(" ") ? " " : "";
        this.textareaEl.value = `${prefix}${commandText} `;
        this.textareaEl.focus();
      }
    });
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
    await this.callbacks.onSend(text, toSend);
  }
}
