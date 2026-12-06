import { App, Modal, Setting, TFolder } from "obsidian";
import { DEFAULT_TECHNICAL_EXCLUSIONS } from "../types/domain";

export class ExcludedFoldersModal extends Modal {
  private selectedFolders: Set<string>;
  private readonly onSave: (excludedPaths: string[]) => Promise<void>;

  constructor(app: App, currentExclusions: string[], onSave: (excludedPaths: string[]) => Promise<void>) {
    super(app);
    this.selectedFolders = new Set(currentExclusions);
    this.onSave = onSave;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("oaiw-modal");

    contentEl.createEl("h2", { text: "Select excluded vault folders" });
    contentEl.createEl("p", {
      cls: "oaiw-muted",
      text: "Selected folders are hidden from automatic context discovery and @ autocomplete. Note: Exclusion patterns are a context filter, not an OS security boundary. Terminal commands executed by the agent follow OS and runtime permissions."
    });

    const folderListEl = contentEl.createDiv({ cls: "oaiw-folder-checklist" });
    const folders = this.getVaultFolders();

    if (folders.length === 0) {
      folderListEl.createEl("p", { cls: "oaiw-muted", text: "No subfolders found in this vault." });
    } else {
      for (const folderPath of folders) {
        const row = folderListEl.createEl("label", { cls: "oaiw-folder-row" });
        const checkbox = row.createEl("input", { type: "checkbox" });
        checkbox.checked = this.selectedFolders.has(folderPath);
        checkbox.addEventListener("change", () => {
          if (checkbox.checked) {
            this.selectedFolders.add(folderPath);
          } else {
            this.selectedFolders.delete(folderPath);
          }
        });
        row.createSpan({ text: folderPath });
      }
    }

    const actions = new Setting(contentEl);
    actions.addButton((btn) =>
      btn.setButtonText("Skip for now").onClick(async () => {
        await this.onSave(Array.from(this.selectedFolders));
        this.close();
      })
    );
    actions.addButton((btn) =>
      btn
        .setButtonText("Save exclusions")
        .setCta()
        .onClick(async () => {
          for (const tech of DEFAULT_TECHNICAL_EXCLUSIONS) {
            this.selectedFolders.add(tech);
          }
          await this.onSave(Array.from(this.selectedFolders));
          this.close();
        })
    );
  }

  private getVaultFolders(): string[] {
    const root = this.app.vault.getRoot();
    const result: string[] = [];

    const configDir = this.app.vault.configDir;
    const walk = (folder: TFolder, depth: number): void => {
      if (depth > 3) return;
      for (const child of folder.children) {
        if (child instanceof TFolder && !child.path.startsWith(configDir)) {
          result.push(child.path);
          walk(child, depth + 1);
        }
      }
    };

    walk(root, 0);
    return result.sort((a, b) => a.localeCompare(b));
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
