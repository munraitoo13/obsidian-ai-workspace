import { App, Plugin, PluginSettingTab, Setting } from "obsidian";
import { AutonomyMode, PluginSettings } from "../types/domain";
import { ExcludedFoldersModal } from "./ExcludedFoldersModal";

export interface SettingsHost {
  settings: PluginSettings;
  saveSettings: () => Promise<void>;
  detectAndTestConnection: () => Promise<{ ok: boolean; summary: string }>;
  getDiagnosticsSummary: () => string;
  clearLogs: () => void;
  getDatabasePath: () => string;
  exportDatabaseBackup: () => Promise<string>;
  clearAllData: () => Promise<void>;
}

export class WorkspaceSettingsTab extends PluginSettingTab {
  private readonly host: SettingsHost;

  constructor(app: App, plugin: Plugin, host: SettingsHost) {
    super(app, plugin);
    this.host = host;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl("h2", { text: "Obsidian AI Workspace" });

    new Setting(containerEl)
      .setName("Autonomy preference")
      .setDesc("Maps to Antigravity session modes. Mandatory provider permission prompts are never bypassed.")
      .addDropdown((dd) =>
        dd
          .addOption("autonomous", "Autonomous (auto)")
          .addOption("assisted", "Assisted (accept-edits)")
          .addOption("approval", "Approval (default)")
          .addOption("plan", "Plan (plan)")
          .setValue(this.host.settings.autonomyPreference)
          .onChange(async (val) => {
            this.host.settings.autonomyPreference = val as AutonomyMode;
            await this.host.saveSettings();
          })
      );

    containerEl.createEl("h3", { text: "Antigravity (ACP)" });

    new Setting(containerEl)
      .setName("Antigravity executable path")
      .setDesc("Leave blank to auto-detect agy in PATH, /usr/bin/agy, or ~/.local/bin/agy.")
      .addText((text) =>
        text
          .setPlaceholder("/usr/bin/agy")
          .setValue(this.host.settings.antigravityPath)
          .onChange(async (val) => {
            this.host.settings.antigravityPath = val.trim();
            await this.host.saveSettings();
          })
      );

    const statusSetting = new Setting(containerEl)
      .setName("Connection test")
      .setDesc("Verify agy detection and ACP initialization without sending a prompt.");
    statusSetting.addButton((btn) =>
      btn.setButtonText("Test connection").onClick(async () => {
        btn.setDisabled(true);
        btn.setButtonText("Testing...");
        const res = await this.host.detectAndTestConnection();
        statusSetting.setDesc(res.summary);
        btn.setDisabled(false);
        btn.setButtonText("Test connection");
      })
    );

    containerEl.createEl("h3", { text: "Context and exclusions" });

    new Setting(containerEl)
      .setName("Excluded vault folders")
      .setDesc(
        `Currently excluded: ${this.host.settings.excludedPaths.join(", ") || "None"}. Exclusions filter automatic context discovery only; they are not an OS security boundary.`
      )
      .addButton((btn) =>
        btn.setButtonText("Select excluded folders").onClick(() => {
          new ExcludedFoldersModal(this.app, this.host.settings.excludedPaths, async (next) => {
            this.host.settings.excludedPaths = next;
            this.host.settings.exclusionsPrompted = true;
            await this.host.saveSettings();
            this.display();
          }).open();
        })
      );

    new Setting(containerEl)
      .setName("Profile instructions")
      .setDesc("Highest-precedence instructions appended to the Antigravity system prompt.")
      .addTextArea((area) => {
        area
          .setPlaceholder("Optional instructions for your Antigravity workspace...")
          .setValue(this.host.settings.profileInstructions)
          .onChange(async (val) => {
            this.host.settings.profileInstructions = val;
            await this.host.saveSettings();
          });
        area.inputEl.rows = 4;
      });

    containerEl.createEl("h3", { text: "Storage" });

    new Setting(containerEl)
      .setName("Database location")
      .setDesc(this.host.getDatabasePath())
      .addButton((btn) =>
        btn.setButtonText("Export backup").onClick(async () => {
          const dest = await this.host.exportDatabaseBackup();
          btn.setButtonText(`Saved`);
          setTimeout(() => btn.setButtonText("Export backup"), 2000);
          if (dest) {
            new Setting(containerEl).setDesc(`Backup written to ${dest}`);
          }
        })
      )
      .addButton((btn) =>
        btn
          .setButtonText("Clear all data")
          .setWarning()
          .onClick(async () => {
            if (window.confirm("Delete all stored conversations and messages?")) {
              await this.host.clearAllData();
              this.display();
            }
          })
      );

    containerEl.createEl("h3", { text: "Diagnostics" });

    const diagPre = containerEl.createEl("pre", {
      cls: "oaiw-diagnostics-pre",
      text: this.host.getDiagnosticsSummary()
    });

    new Setting(containerEl)
      .setName("Clear diagnostic logs")
      .addButton((btn) =>
        btn.setButtonText("Clear logs").onClick(() => {
          this.host.clearLogs();
          diagPre.setText(this.host.getDiagnosticsSummary());
        })
      );
  }
}
