import { App, Modal } from "obsidian";

export class ConfirmModal extends Modal {
  private readonly titleText: string;
  private readonly messageText: string;
  private readonly confirmLabel: string;
  private readonly onConfirm: () => void;

  constructor(
    app: App,
    options: {
      title: string;
      message: string;
      confirmLabel?: string;
      onConfirm: () => void;
    }
  ) {
    super(app);
    this.titleText = options.title;
    this.messageText = options.message;
    this.confirmLabel = options.confirmLabel ?? "Delete";
    this.onConfirm = options.onConfirm;
  }

  onOpen(): void {
    this.modalEl.addClass("oaiw-confirm-modal");
    const { contentEl } = this;
    contentEl.empty();

    contentEl.createEl("h3", { cls: "oaiw-confirm-title", text: this.titleText });
    contentEl.createEl("p", { cls: "oaiw-confirm-message", text: this.messageText });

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
      this.onConfirm();
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
