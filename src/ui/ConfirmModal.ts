import { App, Modal, Setting } from "obsidian";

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
    const { contentEl } = this;
    contentEl.empty();

    contentEl.createEl("h3", { text: this.titleText });
    contentEl.createEl("p", { cls: "oaiw-muted", text: this.messageText });

    new Setting(contentEl)
      .addButton((btn) =>
        btn.setButtonText("Cancel").onClick(() => {
          this.close();
        })
      )
      .addButton((btn) =>
        btn
          .setButtonText(this.confirmLabel)
          .setWarning()
          .onClick(() => {
            this.close();
            this.onConfirm();
          })
      );
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
