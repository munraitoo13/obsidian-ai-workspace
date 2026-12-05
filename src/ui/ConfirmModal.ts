import { App, Modal } from "obsidian";

export class ConfirmModal extends Modal {
  private readonly titleText: string;
  private readonly messageText: string;
  private readonly confirmLabel: string;
  private readonly checkboxConfig?: { label: string; defaultChecked: boolean };
  private readonly onConfirm: (checkboxChecked: boolean) => void;

  constructor(
    app: App,
    options: {
      title: string;
      message: string;
      confirmLabel?: string;
      checkbox?: { label: string; defaultChecked: boolean };
      onConfirm: (checkboxChecked: boolean) => void;
    }
  ) {
    super(app);
    this.titleText = options.title;
    this.messageText = options.message;
    this.confirmLabel = options.confirmLabel ?? "Delete";
    this.checkboxConfig = options.checkbox;
    this.onConfirm = options.onConfirm;
  }

  onOpen(): void {
    this.modalEl.addClass("oaiw-confirm-modal");
    const { contentEl } = this;
    contentEl.empty();

    contentEl.createEl("h3", { cls: "oaiw-confirm-title", text: this.titleText });
    contentEl.createEl("p", { cls: "oaiw-confirm-message", text: this.messageText });

    let checked = this.checkboxConfig?.defaultChecked ?? false;
    if (this.checkboxConfig) {
      const labelEl = contentEl.createEl("label", { cls: "oaiw-confirm-checkbox" });
      const inputEl = labelEl.createEl("input", { type: "checkbox" });
      inputEl.checked = checked;
      inputEl.addEventListener("change", () => {
        checked = inputEl.checked;
      });
      labelEl.createSpan({ text: this.checkboxConfig.label });
    }

    const actions = contentEl.createDiv({ cls: "oaiw-confirm-actions" });
    const cancelBtn = actions.createEl("button", {
      type: "button",
      cls: "oaiw-confirm-btn",
      text: "Cancel"
    });
    cancelBtn.addEventListener("click", () => this.close());

    const confirmBtn = actions.createEl("button", {
      type: "button",
      cls: "oaiw-confirm-btn is-danger",
      text: this.confirmLabel
    });
    confirmBtn.addEventListener("click", () => {
      this.close();
      this.onConfirm(checked);
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
