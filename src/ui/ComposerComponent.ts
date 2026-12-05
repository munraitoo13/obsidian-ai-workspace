import { Menu, setIcon } from "obsidian";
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
  private sendBtnEl: HTMLButtonElement | null = null;
  private openMenu: { optId: string; menu: Menu } | null = null;
  private justClosedOptId: string | null = null;
  private sendOnEnter = true;

  constructor(callbacks: ComposerCallbacks, sendOnEnter = true) {
    this.callbacks = callbacks;
    this.sendOnEnter = sendOnEnter;
  }

  render(container: HTMLElement, isRunning: boolean): void {
    const previousText = this.textareaEl?.value ?? "";
    container.empty();
    this.sendBtnEl = null;

    const box = container.createDiv({ cls: "oaiw-composer-box" });

    this.chipsEl = box.createDiv({ cls: "oaiw-composer-chips" });
    this.renderChips();

    const textarea = box.createEl("textarea", {
      cls: "oaiw-composer-input",
      attr: {
        rows: "1",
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
        this.updateSendButtonVisibility();
        fileInput.value = "";
      }
    });

    const toolbar = box.createDiv({ cls: "oaiw-composer-toolbar" });
    const leftTools = toolbar.createDiv({ cls: "oaiw-composer-tools-left" });

    const compactBtn = leftTools.createEl("button", {
      type: "button",
      cls: "clickable-icon oaiw-icon-btn oaiw-compact-menu-btn",
      attr: { "aria-label": "Workspace actions", "aria-haspopup": "menu", "aria-expanded": "false" }
    });
    setIcon(compactBtn, "plus");

    const fullLeft = leftTools.createDiv({ cls: "oaiw-composer-full-left" });

    const attachBtn = fullLeft.createEl("button", {
      type: "button",
      cls: "clickable-icon oaiw-icon-btn",
      attr: { "aria-label": "Attach file", title: "Attach file" }
    });
    setIcon(attachBtn, "paperclip");
    attachBtn.addEventListener("click", () => fileInput.click());

    const contextBtn = fullLeft.createEl("button", {
      type: "button",
      cls: "clickable-icon oaiw-icon-btn",
      attr: { "aria-label": "Add vault context (@)", title: "Add vault context (@)" }
    });
    setIcon(contextBtn, "at-sign");
    contextBtn.addEventListener("click", () => this.triggerVaultContext());

    const slashBtn = fullLeft.createEl("button", {
      type: "button",
      cls: "clickable-icon oaiw-icon-btn",
      attr: { "aria-label": "Insert slash command (/)", title: "Insert slash command (/)" }
    });
    setIcon(slashBtn, "slash");
    slashBtn.addEventListener("click", () => this.triggerSlashCommand());

    const configOptions = this.callbacks.getConfigOptions();
    const leftOptions = configOptions.filter((o) => o.id !== "mode");
    const modeOption = configOptions.find((o) => o.id === "mode");

    if (leftOptions.length > 0) {
      const pickersWrap = fullLeft.createDiv({ cls: "oaiw-composer-pickers" });
      for (const opt of leftOptions) {
        this.renderPickerButton(pickersWrap, opt);
      }
    }

    compactBtn.addEventListener("pointerdown", () => {
      if (this.openMenu?.optId === "__compact__") {
        this.justClosedOptId = "__compact__";
        this.openMenu.menu.hide();
      }
    });

    compactBtn.addEventListener("click", () => {
      if (this.justClosedOptId === "__compact__") {
        this.justClosedOptId = null;
        return;
      }

      compactBtn.addClass("is-open");
      compactBtn.setAttr("aria-expanded", "true");

      const menu = new Menu();
      this.openMenu = { optId: "__compact__", menu };

      menu.addItem((item) =>
        item
          .setTitle("Attach file")
          .setIcon("paperclip")
          .onClick(() => fileInput.click())
      );
      menu.addItem((item) =>
        item
          .setTitle("Add vault context (@)")
          .setIcon("at-sign")
          .onClick(() => this.triggerVaultContext())
      );
      menu.addItem((item) =>
        item
          .setTitle("Insert slash command (/)")
          .setIcon("slash")
          .onClick(() => this.triggerSlashCommand())
      );

      if (configOptions.length > 0) {
        menu.addSeparator();
        for (const opt of configOptions) {
          const activeChoice = opt.options.find((c) => c.value === opt.currentValue) ?? opt.options[0];
          menu.addItem((item) =>
            item
              .setTitle(`${opt.name}: ${activeChoice?.name ?? opt.currentValue}`)
              .setIcon("chevron-right")
              .onClick(() => {
                const subMenu = new Menu();
                for (const choice of opt.options) {
                  subMenu.addItem((subItem) =>
                    subItem
                      .setTitle(choice.name)
                      .setChecked(choice.value === opt.currentValue)
                      .onClick(() => void this.callbacks.onConfigChange(opt.id, choice.value))
                  );
                }
                this.showMenuClearOfButton(subMenu, compactBtn);
              })
          );
        }
      }

      menu.onHide(() => {
        if (this.openMenu?.menu === menu) {
          this.openMenu = null;
        }
        compactBtn.removeClass("is-open");
        compactBtn.setAttr("aria-expanded", "false");
      });

      this.showMenuClearOfButton(menu, compactBtn);
    });

    const rightTools = toolbar.createDiv({ cls: "oaiw-composer-tools-right" });
    if (modeOption) {
      const modeBtn = this.renderPickerButton(rightTools, modeOption);
      modeBtn.addClass("oaiw-composer-mode-picker");
    }

    if (isRunning) {
      const stopBtn = rightTools.createEl("button", {
        type: "button",
        cls: "oaiw-stop-btn",
        attr: { "aria-label": "Stop generation" }
      });
      setIcon(stopBtn, "square");
      stopBtn.createSpan({ text: "Stop" });
      stopBtn.addEventListener("click", () => void this.callbacks.onCancel());
    } else {
      const sendBtn = rightTools.createEl("button", {
        type: "button",
        cls: "mod-cta oaiw-send-btn",
        attr: { "aria-label": "Send message" }
      });
      setIcon(sendBtn, "arrow-up");
      sendBtn.addEventListener("click", () => void this.submit());
      this.sendBtnEl = sendBtn;
      this.updateSendButtonVisibility();
    }

    textarea.addEventListener("input", () => {
      textarea.style.height = "auto";
      const nextHeight = Math.max(44, Math.min(textarea.scrollHeight, 220));
      textarea.style.height = `${nextHeight}px`;
      textarea.style.overflowY = textarea.scrollHeight > 220 ? "auto" : "hidden";
      this.updateSendButtonVisibility();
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
              this.updateSendButtonVisibility();
            }
          }
        }
      }
    });
  }

  setText(text: string): void {
    if (!this.textareaEl) return;
    this.textareaEl.value = text;
    this.textareaEl.style.height = "auto";
    const nextHeight = Math.max(44, Math.min(this.textareaEl.scrollHeight, 220));
    this.textareaEl.style.height = `${nextHeight}px`;
    this.textareaEl.style.overflowY = this.textareaEl.scrollHeight > 220 ? "auto" : "hidden";
    this.updateSendButtonVisibility();
    this.textareaEl.focus();
  }

  private renderPickerButton(parent: HTMLElement, opt: SessionConfigOption): HTMLButtonElement {
    const activeChoice = opt.options.find((c) => c.value === opt.currentValue) ?? opt.options[0];
    const btn = parent.createEl("button", {
      type: "button",
      cls: "oaiw-picker-btn",
      attr: {
        "aria-label": opt.name,
        "aria-haspopup": "menu",
        "aria-expanded": "false"
      }
    });
    btn.createSpan({ cls: "oaiw-picker-label", text: activeChoice?.name ?? opt.currentValue });
    const chevron = btn.createSpan({ cls: "oaiw-picker-chevron" });
    setIcon(chevron, "chevron-down");

    btn.addEventListener("pointerdown", () => {
      if (this.openMenu?.optId === opt.id) {
        this.justClosedOptId = opt.id;
        this.openMenu.menu.hide();
      }
    });

    btn.addEventListener("click", () => {
      if (this.justClosedOptId === opt.id) {
        this.justClosedOptId = null;
        return;
      }

      btn.addClass("is-open");
      btn.setAttr("aria-expanded", "true");

      const menu = new Menu();
      this.openMenu = { optId: opt.id, menu };
      for (const choice of opt.options) {
        menu.addItem((item) =>
          item
            .setTitle(choice.name)
            .setChecked(choice.value === opt.currentValue)
            .onClick(() => {
              void this.callbacks.onConfigChange(opt.id, choice.value);
            })
        );
      }
      menu.onHide(() => {
        if (this.openMenu?.menu === menu) {
          this.openMenu = null;
        }
        btn.removeClass("is-open");
        btn.setAttr("aria-expanded", "false");
      });

      this.showMenuClearOfButton(menu, btn);
    });

    return btn;
  }

  private showMenuClearOfButton(menu: Menu, btn: HTMLElement): void {
    const rect = btn.getBoundingClientRect();
    menu.showAtPosition({ x: rect.left, y: rect.bottom + 6 });

    const menuEl = (menu as unknown as { dom?: HTMLElement }).dom;
    if (menuEl) {
      const menuRect = menuEl.getBoundingClientRect();
      if (rect.bottom + 6 + menuRect.height > window.innerHeight - 8) {
        menuEl.style.top = `${Math.max(8, rect.top - menuRect.height - 6)}px`;
      } else {
        menuEl.style.top = `${rect.bottom + 6}px`;
      }
      if (rect.left + menuRect.width > window.innerWidth - 8) {
        menuEl.style.left = `${Math.max(8, rect.right - menuRect.width)}px`;
      }
    }
  }

  private updateSendButtonVisibility(): void {
    if (!this.sendBtnEl) return;
    const hasText = (this.textareaEl?.value.trim().length ?? 0) > 0;
    const hasAttachments = this.attachments.length > 0;
    if (hasText || hasAttachments) {
      this.sendBtnEl.removeClass("is-hidden");
    } else {
      this.sendBtnEl.addClass("is-hidden");
    }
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
      this.updateSendButtonVisibility();
    });
  }

  private triggerSlashCommand(): void {
    this.callbacks.onOpenSlashCommand((commandText) => {
      if (this.textareaEl) {
        const prefix = this.textareaEl.value && !this.textareaEl.value.endsWith(" ") ? " " : "";
        this.textareaEl.value = `${prefix}${commandText} `;
        this.textareaEl.focus();
      }
      this.updateSendButtonVisibility();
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
        type: "button",
        cls: "clickable-icon oaiw-chip-remove",
        text: "×",
        attr: { "aria-label": `Remove ${att.name}` }
      });
      removeBtn.addEventListener("click", () => {
        this.attachments = this.attachments.filter((a) => a.id !== att.id);
        this.renderChips();
        this.updateSendButtonVisibility();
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
    this.updateSendButtonVisibility();
    await this.callbacks.onSend(text, toSend);
  }
}
