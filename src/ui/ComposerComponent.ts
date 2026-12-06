import { Menu, setIcon } from "obsidian";
import { AttachmentRecord, ProviderId, SessionConfigOption } from "../types/domain";

export interface ComposerCallbacks {
  onSend: (text: string, attachments: AttachmentRecord[]) => Promise<void>;
  onCancel: () => Promise<void>;
  onOpenVaultContext: (insertCallback: (mentionText: string, attachment?: AttachmentRecord) => void) => void;
  onOpenSlashCommand: (insertCallback: (commandText: string) => void) => void;
  onAttachFiles: (files: FileList) => Promise<AttachmentRecord[]>;
  onPasteImage: (file: File) => Promise<AttachmentRecord | null>;
  getConfigOptions: () => SessionConfigOption[];
  onConfigChange: (configId: string, value: string) => Promise<void>;
  getAvailableProviders?: () => Array<{ id: ProviderId; displayName: string }>;
  getActiveProviderId?: () => ProviderId;
  canSwitchProvider?: () => boolean;
  onSelectProvider?: (providerId: ProviderId) => void;
  isLoadingOptions?: () => boolean;
}

export class ComposerComponent {
  private readonly callbacks: ComposerCallbacks;
  private attachments: AttachmentRecord[] = [];
  private textareaEl: HTMLTextAreaElement | null = null;
  private chipsEl: HTMLElement | null = null;
  private sendBtnEl: HTMLButtonElement | null = null;
  private openMenu: { optId: string; menu: Menu } | null = null;
  private justClosedOptId: string | null = null;
  private compactPopover: {
    root: HTMLElement;
    btn: HTMLElement;
    cleanup: () => void;
  } | null = null;
  private toolbarObserver: ResizeObserver | null = null;
  private sendOnEnter = true;

  constructor(callbacks: ComposerCallbacks, sendOnEnter = true) {
    this.callbacks = callbacks;
    this.sendOnEnter = sendOnEnter;
  }

  closeMenus(): void {
    this.toolbarObserver?.disconnect();
    this.toolbarObserver = null;
    this.closeCompactPopover();
    if (this.openMenu) {
      this.openMenu.menu.hide();
      this.openMenu = null;
    }
  }

  render(container: HTMLElement, isRunning: boolean): void {
    this.toolbarObserver?.disconnect();
    this.toolbarObserver = null;
    this.closeCompactPopover();
    const previousText = this.textareaEl?.value ?? "";
    container.empty();
    this.sendBtnEl = null;

    const box = container.createDiv({ cls: "oaiw-composer-box" });

    this.chipsEl = box.createDiv({ cls: "oaiw-composer-chips" });
    this.renderChips();

    const providers = this.callbacks.getAvailableProviders?.() ?? [];
    const activeProviderId = this.callbacks.getActiveProviderId?.() ?? "antigravity";
    const activeProviderName =
      providers.find((p) => p.id === activeProviderId)?.displayName ?? "Antigravity";
    const canSwitchProvider = this.callbacks.canSwitchProvider?.() ?? false;

    const textarea = box.createEl("textarea", {
      cls: "oaiw-composer-input",
      attr: {
        rows: "1",
        placeholder: `Ask ${activeProviderName} anything... (@ for vault context, / for commands)`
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
    fileInput.addEventListener("change", () => {
      if (fileInput.files && fileInput.files.length > 0) {
        const files = fileInput.files;
        void (async () => {
          const added = await this.callbacks.onAttachFiles(files);
          this.attachments.push(...added);
          this.renderChips();
          this.updateSendButtonVisibility();
          fileInput.value = "";
        })();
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

    if (providers.length > 0) {
      const providerWrap = fullLeft.createDiv({ cls: "oaiw-composer-provider-wrap" });
      if (canSwitchProvider) {
        this.renderProviderPickerButton(providerWrap, providers, activeProviderId, activeProviderName);
      } else {
        providerWrap.createSpan({ cls: "oaiw-provider-badge", text: activeProviderName });
      }
    }

    if (leftOptions.length > 0) {
      const primaryLeftOptions = leftOptions.slice(0, 2);
      const overflowLeftOptions = leftOptions.slice(2);
      const pickersWrap = fullLeft.createDiv({ cls: "oaiw-composer-pickers" });
      for (const opt of primaryLeftOptions) {
        this.renderPickerButton(pickersWrap, opt);
      }
      if (overflowLeftOptions.length > 0) {
        const overflowBtn = pickersWrap.createEl("button", {
          type: "button",
          cls: "clickable-icon oaiw-icon-btn oaiw-overflow-options-btn",
          attr: {
            "aria-label": "More options",
            "aria-haspopup": "menu",
            "aria-expanded": "false",
            title: "More options"
          }
        });
        setIcon(overflowBtn, "sliders-horizontal");
        overflowBtn.addEventListener("click", () => {
          if (this.compactPopover?.btn === overflowBtn) {
            this.closeCompactPopover();
            return;
          }
          this.openCompactPopover(
            overflowBtn,
            fileInput,
            overflowLeftOptions,
            [],
            activeProviderId,
            false
          );
        });
      }
    } else if (this.callbacks.isLoadingOptions?.()) {
      fullLeft.createSpan({ cls: "oaiw-provider-loading", text: "Loading options..." });
    }

    compactBtn.addEventListener("click", () => {
      if (this.compactPopover?.btn === compactBtn) {
        this.closeCompactPopover();
        return;
      }
      this.openCompactPopover(
        compactBtn,
        fileInput,
        configOptions,
        canSwitchProvider ? providers : [],
        activeProviderId,
        true
      );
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
      textarea.setCssStyles({ height: "auto" });
      const nextHeight = Math.max(44, Math.min(textarea.scrollHeight, 220));
      textarea.setCssStyles({
        height: `${nextHeight}px`,
        overflowY: textarea.scrollHeight > 220 ? "auto" : "hidden"
      });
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

    textarea.addEventListener("paste", (event) => {
      const items = event.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            event.preventDefault();
            void (async () => {
              const att = await this.callbacks.onPasteImage(file);
              if (att) {
                this.attachments.push(att);
                this.renderChips();
                this.updateSendButtonVisibility();
              }
            })();
          }
        }
      }
    });

    let requiredWidth = 0;
    const syncCompactMode = () => {
      if (toolbar.clientWidth <= 0) return;
      if (requiredWidth === 0) {
        const wasCompact = toolbar.hasClass("is-compact");
        if (wasCompact) toolbar.removeClass("is-compact");
        const sendReserve = this.sendBtnEl?.hasClass("is-hidden") ? 36 : 0;
        requiredWidth = Math.ceil(
          fullLeft.getBoundingClientRect().width +
            rightTools.getBoundingClientRect().width +
            sendReserve +
            16
        );
        if (wasCompact) toolbar.addClass("is-compact");
      }
      toolbar.toggleClass("is-compact", toolbar.clientWidth < requiredWidth);
    };

    window.requestAnimationFrame(() => syncCompactMode());
    if (typeof ResizeObserver !== "undefined") {
      this.toolbarObserver = new ResizeObserver(() => syncCompactMode());
      this.toolbarObserver.observe(toolbar);
    }
  }

  setText(text: string): void {
    if (!this.textareaEl) return;
    this.textareaEl.value = text;
    this.textareaEl.setCssStyles({ height: "auto" });
    const nextHeight = Math.max(44, Math.min(this.textareaEl.scrollHeight, 220));
    this.textareaEl.setCssStyles({
      height: `${nextHeight}px`,
      overflowY: this.textareaEl.scrollHeight > 220 ? "auto" : "hidden"
    });
    this.updateSendButtonVisibility();
    this.textareaEl.focus();
  }

  private closeCompactPopover(): void {
    if (!this.compactPopover) return;
    const { cleanup } = this.compactPopover;
    this.compactPopover = null;
    cleanup();
  }

  private openCompactPopover(
    btn: HTMLElement,
    fileInput: HTMLInputElement,
    configOptions: SessionConfigOption[],
    switchableProviders: Array<{ id: ProviderId; displayName: string }>,
    activeProviderId: ProviderId,
    includeActions = true
  ): void {
    this.closeMenus();

    const root = document.body.createDiv({ cls: "menu oaiw-compact-menu" });
    btn.addClass("is-open");
    btn.setAttr("aria-expanded", "true");

    let activeSubmenu: HTMLElement | null = null;

    const hideSubmenu = () => {
      if (activeSubmenu) {
        activeSubmenu.remove();
        activeSubmenu = null;
      }
      root.querySelectorAll(".oaiw-submenu-trigger.is-active").forEach((el) => {
        el.removeClass("is-active");
      });
    };

    if (includeActions) {
      const addActionRow = (title: string, iconName: string, action: () => void) => {
        const item = root.createDiv({ cls: "menu-item" });
        const iconEl = item.createDiv({ cls: "menu-item-icon" });
        setIcon(iconEl, iconName);
        item.createDiv({ cls: "menu-item-title", text: title });
        item.addEventListener("mouseenter", hideSubmenu);
        item.addEventListener("click", () => {
          this.closeCompactPopover();
          action();
        });
      };

      addActionRow("Attach file", "paperclip", () => fileInput.click());
      addActionRow("Add vault context (@)", "at-sign", () => this.triggerVaultContext());
      addActionRow("Insert slash command (/)", "slash", () => this.triggerSlashCommand());
    }

    if (configOptions.length > 0 || switchableProviders.length > 0) {
      if (includeActions) {
        root.createDiv({ cls: "menu-separator" });
      }

      if (switchableProviders.length > 0) {
        const activeProviderName =
          switchableProviders.find((p) => p.id === activeProviderId)?.displayName ?? activeProviderId;
        const trigger = root.createDiv({ cls: "menu-item oaiw-submenu-trigger" });
        const labelWrap = trigger.createDiv({ cls: "menu-item-title oaiw-submenu-label" });
        labelWrap.createSpan({ text: "Agent" });
        labelWrap.createSpan({
          cls: "oaiw-submenu-value",
          text: activeProviderName
        });
        const arrowEl = trigger.createSpan({ cls: "oaiw-submenu-arrow" });
        setIcon(arrowEl, "chevron-right");

        const openProviderSubmenu = () => {
          hideSubmenu();
          trigger.addClass("is-active");
          const submenu = document.body.createDiv({ cls: "menu oaiw-compact-submenu" });
          for (const provider of switchableProviders) {
            const isSelected = provider.id === activeProviderId;
            const choiceEl = submenu.createDiv({
              cls: `menu-item oaiw-submenu-choice${isSelected ? " is-selected" : ""}`
            });
            choiceEl.createDiv({ cls: "menu-item-title", text: provider.displayName });
            if (isSelected) {
              const checkEl = choiceEl.createSpan({ cls: "oaiw-submenu-check" });
              setIcon(checkEl, "check");
            }
            choiceEl.addEventListener("click", () => {
              this.closeCompactPopover();
              this.callbacks.onSelectProvider?.(provider.id);
            });
          }

          const rootRect = root.getBoundingClientRect();
          const triggerRect = trigger.getBoundingClientRect();
          const subRect = submenu.getBoundingClientRect();

          let left = rootRect.right + 4;
          if (left + subRect.width > window.innerWidth - 8) {
            left = Math.max(8, rootRect.left - subRect.width - 4);
          }
          const top = Math.min(
            Math.max(8, triggerRect.top - 4),
            Math.max(8, window.innerHeight - subRect.height - 8)
          );
          submenu.setCssStyles({ left: `${left}px`, top: `${top}px` });
          activeSubmenu = submenu;
        };

        trigger.addEventListener("mouseenter", openProviderSubmenu);
        trigger.addEventListener("click", (event) => {
          event.stopPropagation();
          openProviderSubmenu();
        });
      }

      for (const opt of configOptions) {
        const activeChoice = opt.options.find((c) => c.value === opt.currentValue) ?? opt.options[0];
        const trigger = root.createDiv({ cls: "menu-item oaiw-submenu-trigger" });
        const labelWrap = trigger.createDiv({ cls: "menu-item-title oaiw-submenu-label" });
        labelWrap.createSpan({ text: opt.name });
        labelWrap.createSpan({
          cls: "oaiw-submenu-value",
          text: activeChoice?.name ?? opt.currentValue
        });
        const arrowEl = trigger.createSpan({ cls: "oaiw-submenu-arrow" });
        setIcon(arrowEl, "chevron-right");

        const openSubmenu = () => {
          hideSubmenu();
          trigger.addClass("is-active");
          const submenu = document.body.createDiv({ cls: "menu oaiw-compact-submenu" });
          for (const choice of opt.options) {
            const isSelected = choice.value === opt.currentValue;
            const choiceEl = submenu.createDiv({
              cls: `menu-item oaiw-submenu-choice${isSelected ? " is-selected" : ""}`
            });
            choiceEl.createDiv({ cls: "menu-item-title", text: choice.name });
            if (isSelected) {
              const checkEl = choiceEl.createSpan({ cls: "oaiw-submenu-check" });
              setIcon(checkEl, "check");
            }
            choiceEl.addEventListener("click", () => {
              this.closeCompactPopover();
              void this.callbacks.onConfigChange(opt.id, choice.value);
            });
          }

          const rootRect = root.getBoundingClientRect();
          const triggerRect = trigger.getBoundingClientRect();
          const subRect = submenu.getBoundingClientRect();

          let left = rootRect.right + 4;
          if (left + subRect.width > window.innerWidth - 8) {
            left = Math.max(8, rootRect.left - subRect.width - 4);
          }
          const top = Math.min(
            Math.max(8, triggerRect.top - 4),
            Math.max(8, window.innerHeight - subRect.height - 8)
          );
          submenu.setCssStyles({ left: `${left}px`, top: `${top}px` });

          activeSubmenu = submenu;
        };

        trigger.addEventListener("mouseenter", openSubmenu);
        trigger.addEventListener("click", (event) => {
          event.stopPropagation();
          openSubmenu();
        });
      }
    }

    const btnRect = btn.getBoundingClientRect();
    const rootRect = root.getBoundingClientRect();
    let top = btnRect.bottom + 6;
    if (btnRect.bottom + 6 + rootRect.height > window.innerHeight - 8) {
      top = Math.max(8, btnRect.top - rootRect.height - 6);
    }
    const left = Math.min(
      Math.max(8, btnRect.left),
      Math.max(8, window.innerWidth - rootRect.width - 8)
    );
    root.setCssStyles({ top: `${top}px`, left: `${left}px` });

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (root.contains(target)) return;
      if (activeSubmenu?.contains(target)) return;
      if (btn.contains(target)) return;
      this.closeCompactPopover();
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        this.closeCompactPopover();
      }
    };

    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);

    this.compactPopover = {
      root,
      btn,
      cleanup: () => {
        document.removeEventListener("pointerdown", onPointerDown, true);
        document.removeEventListener("keydown", onKeyDown, true);
        hideSubmenu();
        root.remove();
        btn.removeClass("is-open");
        btn.setAttr("aria-expanded", "false");
      }
    };
  }

  private renderProviderPickerButton(
    parent: HTMLElement,
    providers: Array<{ id: ProviderId; displayName: string }>,
    activeProviderId: ProviderId,
    activeProviderName: string
  ): HTMLButtonElement {
    const btn = parent.createEl("button", {
      type: "button",
      cls: "oaiw-picker-btn oaiw-provider-picker",
      attr: {
        "aria-label": "Agent provider",
        "aria-haspopup": "menu",
        "aria-expanded": "false"
      }
    });
    btn.createSpan({ cls: "oaiw-picker-label", text: activeProviderName });
    const chevron = btn.createSpan({ cls: "oaiw-picker-chevron" });
    setIcon(chevron, "chevron-down");

    btn.addEventListener("pointerdown", () => {
      if (this.openMenu?.optId === "__provider__") {
        this.justClosedOptId = "__provider__";
        this.openMenu.menu.hide();
      }
    });

    btn.addEventListener("click", () => {
      if (this.justClosedOptId === "__provider__") {
        this.justClosedOptId = null;
        return;
      }

      btn.addClass("is-open");
      btn.setAttr("aria-expanded", "true");

      const menu = new Menu();
      this.openMenu = { optId: "__provider__", menu };
      for (const provider of providers) {
        menu.addItem((item) =>
          item
            .setTitle(provider.displayName)
            .setChecked(provider.id === activeProviderId)
            .onClick(() => {
              this.callbacks.onSelectProvider?.(provider.id);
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
      const top =
        rect.bottom + 6 + menuRect.height > window.innerHeight - 8
          ? `${Math.max(8, rect.top - menuRect.height - 6)}px`
          : `${rect.bottom + 6}px`;
      const styles: Partial<CSSStyleDeclaration> = { top };
      if (rect.left + menuRect.width > window.innerWidth - 8) {
        styles.left = `${Math.max(8, rect.right - menuRect.width)}px`;
      }
      menuEl.setCssStyles(styles);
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
    this.textareaEl.setCssStyles({ height: "auto" });
    this.attachments = [];
    this.renderChips();
    this.updateSendButtonVisibility();
    await this.callbacks.onSend(text, toSend);
  }
}
