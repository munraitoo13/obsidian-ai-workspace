import { App, FuzzySuggestModal, TAbstractFile, TFile } from "obsidian";
import { ExclusionMatcher } from "../context/ExclusionMatcher";

export class VaultContextModal extends FuzzySuggestModal<TAbstractFile> {
  private readonly matcher: ExclusionMatcher;
  private readonly onSelectFile: (file: TAbstractFile) => void;

  constructor(app: App, matcher: ExclusionMatcher, onSelectFile: (file: TAbstractFile) => void) {
    super(app);
    this.matcher = matcher;
    this.onSelectFile = onSelectFile;
    this.setPlaceholder("Select a vault note or folder to reference (@)...");
  }

  getItems(): TAbstractFile[] {
    const configDir = this.app.vault.configDir;
    return this.app.vault
      .getAllLoadedFiles()
      .filter((f) => f.path !== "/" && !f.path.startsWith(configDir) && !this.matcher.isExcluded(f.path))
      .sort((a, b) => {
        if (a instanceof TFile && !(b instanceof TFile)) return -1;
        if (!(a instanceof TFile) && b instanceof TFile) return 1;
        return a.path.localeCompare(b.path);
      });
  }

  getItemText(item: TAbstractFile): string {
    return item.path;
  }

  onChooseItem(item: TAbstractFile): void {
    this.onSelectFile(item);
  }
}
