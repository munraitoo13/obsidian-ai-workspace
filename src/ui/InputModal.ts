import { App, Modal, Setting } from "obsidian";

export interface InputModalOptions {
  title: string;
  placeholder?: string;
  initialValue: string;
  submitLabel?: string;
  onSubmit: (value: string) => void;
}

export class InputModal extends Modal {
  private readonly options: InputModalOptions;
  private value: string;

  constructor(app: App, options: InputModalOptions) {
    super(app);
    this.options = options;
    this.value = options.initialValue;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    this.setTitle(this.options.title);

    new Setting(contentEl).addText((text) => {
      text.setValue(this.value);
      if (this.options.placeholder) {
        text.setPlaceholder(this.options.placeholder);
      }
      text.onChange((next) => {
        this.value = next;
      });
      text.inputEl.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          this.submit();
        }
      });
      window.setTimeout(() => text.inputEl.focus(), 0);
    });

    new Setting(contentEl)
      .addButton((btn) =>
        btn.setButtonText("Cancel").onClick(() => {
          this.close();
        })
      )
      .addButton((btn) =>
        btn
          .setButtonText(this.options.submitLabel ?? "Save")
          .setCta()
          .onClick(() => {
            this.submit();
          })
      );
  }

  private submit(): void {
    const trimmed = this.value.trim();
    if (trimmed) {
      this.options.onSubmit(trimmed);
    }
    this.close();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
