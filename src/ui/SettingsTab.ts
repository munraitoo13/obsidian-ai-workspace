import { App, Plugin, PluginSettingTab, Setting, SettingDefinitionItem } from "obsidian";
import { AutonomyMode, PluginSettings } from "../types/domain";
import { ConfirmModal } from "./ConfirmModal";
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

  getControlValue(key: string): unknown {
    switch (key) {
      case "autonomyPreference":
        return this.host.settings.autonomyPreference;
      case "antigravityPath":
        return this.host.settings.antigravityPath;
      case "profileInstructions":
        return this.host.settings.profileInstructions;
      default:
        return undefined;
    }
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    switch (key) {
      case "autonomyPreference":
        this.host.settings.autonomyPreference = String(value) as AutonomyMode;
        await this.host.saveSettings();
        break;
      case "antigravityPath":
        this.host.settings.antigravityPath = String(value ?? "").trim();
        await this.host.saveSettings();
        break;
      case "profileInstructions":
        this.host.settings.profileInstructions = String(value ?? "");
        await this.host.saveSettings();
        break;
      default:
        break;
    }
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    return [
      {
        name: "Autonomy preference",
        desc: "Maps to Antigravity session modes. Mandatory provider permission prompts are never bypassed.",
        control: {
          type: "dropdown",
          key: "autonomyPreference",
          options: {
            autonomous: "Autonomous (auto)",
            assisted: "Assisted (accept-edits)",
            approval: "Approval (default)",
            plan: "Plan (plan)"
          }
        }
      },
      {
        type: "group",
        heading: "Antigravity (ACP)",
        items: [
          {
            name: "Antigravity executable path",
            desc: "Leave blank to auto-detect agy in PATH or standard install locations.",
            control: {
              type: "text",
              key: "antigravityPath",
              placeholder:
                process.platform === "win32"
                  ? "C:\\Users\\...\\agy.cmd"
                  : process.platform === "darwin"
                    ? "/opt/homebrew/bin/agy"
                    : "/usr/bin/agy"
            }
          },
          {
            name: "Connection test",
            desc: "Verify agy detection and ACP initialization without sending a prompt.",
            render: (setting: Setting) => {
              setting.addButton((btn) =>
                btn.setButtonText("Test connection").onClick(() => {
                  void (async () => {
                    btn.setDisabled(true);
                    btn.setButtonText("Testing...");
                    const res = await this.host.detectAndTestConnection();
                    setting.setDesc(res.summary);
                    btn.setDisabled(false);
                    btn.setButtonText("Test connection");
                  })();
                })
              );
            }
          }
        ]
      },
      {
        type: "group",
        heading: "Context and exclusions",
        items: [
          {
            name: "Excluded vault folders",
            desc: `Currently excluded: ${this.host.settings.excludedPaths.join(", ") || "None"}. Exclusions filter automatic context discovery only; they are not an OS security boundary.`,
            render: (setting: Setting) => {
              setting.addButton((btn) =>
                btn.setButtonText("Select excluded folders").onClick(() => {
                  new ExcludedFoldersModal(this.app, this.host.settings.excludedPaths, async (next) => {
                    this.host.settings.excludedPaths = next;
                    this.host.settings.exclusionsPrompted = true;
                    await this.host.saveSettings();
                    this.update();
                  }).open();
                })
              );
            }
          },
          {
            name: "Profile instructions",
            desc: "Highest-precedence instructions appended to the Antigravity system prompt.",
            control: {
              type: "textarea",
              key: "profileInstructions",
              placeholder: "Optional instructions for your Antigravity workspace...",
              rows: 4
            }
          }
        ]
      },
      {
        type: "group",
        heading: "Storage",
        items: [
          {
            name: "Database location",
            desc: this.host.getDatabasePath(),
            render: (setting: Setting) => {
              setting
                .addButton((btn) =>
                  btn.setButtonText("Export backup").onClick(() => {
                    void (async () => {
                      const dest = await this.host.exportDatabaseBackup();
                      btn.setButtonText("Saved");
                      window.setTimeout(() => btn.setButtonText("Export backup"), 2000);
                      if (dest) {
                        setting.setDesc(`Backup written to ${dest}`);
                      }
                    })();
                  })
                )
                .addButton((btn) =>
                  btn
                    .setButtonText("Clear all data")
                    .setDestructive()
                    .onClick(() => {
                      new ConfirmModal(this.app, {
                        title: "Clear all data?",
                        message: "Delete all stored conversations and messages from the local database?",
                        confirmLabel: "Clear all",
                        onConfirm: () => {
                          void (async () => {
                            await this.host.clearAllData();
                            this.update();
                          })();
                        }
                      }).open();
                    })
                );
            }
          }
        ]
      },
      {
        type: "group",
        heading: "Diagnostics",
        items: [
          {
            name: "Diagnostic logs",
            render: (setting: Setting) => {
              const pre = setting.settingEl.createEl("pre", {
                cls: "oaiw-diagnostics-pre",
                text: this.host.getDiagnosticsSummary()
              });
              setting.addButton((btn) =>
                btn.setButtonText("Clear logs").onClick(() => {
                  this.host.clearLogs();
                  pre.setText(this.host.getDiagnosticsSummary());
                })
              );
            }
          }
        ]
      }
    ];
  }
}
