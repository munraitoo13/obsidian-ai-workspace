import { App, Plugin, PluginSettingTab, Setting, SettingDefinitionItem } from "obsidian";
import { AutonomyMode, PluginSettings, ProviderId } from "../types/domain";
import { ConfirmModal } from "./ConfirmModal";
import { ExcludedFoldersModal } from "./ExcludedFoldersModal";

export interface SettingsHost {
  settings: PluginSettings;
  saveSettings: () => Promise<void>;
  detectAndTestConnection: (providerId?: ProviderId) => Promise<{ ok: boolean; summary: string }>;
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
      case "defaultProviderId":
        return this.host.settings.defaultProviderId;
      case "autonomyPreference":
        return this.host.settings.autonomyPreference;
      case "antigravityPath":
        return this.host.settings.providers.antigravity.executablePath;
      case "claudeCodePath":
        return this.host.settings.providers["claude-code"].executablePath;
      case "claudeCodeAllowNpx":
        return Boolean(this.host.settings.providers["claude-code"].allowNpxFallback);
      case "codexPath":
        return this.host.settings.providers.codex.executablePath;
      case "codexAllowNpx":
        return Boolean(this.host.settings.providers.codex.allowNpxFallback);
      case "opencodePath":
        return this.host.settings.providers.opencode.executablePath;
      case "customName":
        return this.host.settings.providers.custom.displayName ?? "Custom ACP";
      case "customPath":
        return this.host.settings.providers.custom.executablePath;
      case "customArgs":
        return this.host.settings.providers.custom.args.join(" ");
      case "profileInstructions":
        return this.host.settings.profileInstructions;
      default:
        return undefined;
    }
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    switch (key) {
      case "defaultProviderId":
        this.host.settings.defaultProviderId = String(value) as ProviderId;
        await this.host.saveSettings();
        break;
      case "autonomyPreference":
        this.host.settings.autonomyPreference = String(value) as AutonomyMode;
        await this.host.saveSettings();
        break;
      case "antigravityPath":
        this.host.settings.providers.antigravity.executablePath = String(value ?? "").trim();
        this.host.settings.antigravityPath = this.host.settings.providers.antigravity.executablePath;
        await this.host.saveSettings();
        break;
      case "claudeCodePath":
        this.host.settings.providers["claude-code"].executablePath = String(value ?? "").trim();
        await this.host.saveSettings();
        break;
      case "claudeCodeAllowNpx":
        this.host.settings.providers["claude-code"].allowNpxFallback = Boolean(value);
        await this.host.saveSettings();
        break;
      case "codexPath":
        this.host.settings.providers.codex.executablePath = String(value ?? "").trim();
        await this.host.saveSettings();
        break;
      case "codexAllowNpx":
        this.host.settings.providers.codex.allowNpxFallback = Boolean(value);
        await this.host.saveSettings();
        break;
      case "opencodePath":
        this.host.settings.providers.opencode.executablePath = String(value ?? "").trim();
        await this.host.saveSettings();
        break;
      case "customName":
        this.host.settings.providers.custom.displayName = String(value ?? "").trim() || "Custom ACP";
        await this.host.saveSettings();
        break;
      case "customPath":
        this.host.settings.providers.custom.executablePath = String(value ?? "").trim();
        await this.host.saveSettings();
        break;
      case "customArgs":
        this.host.settings.providers.custom.args = String(value ?? "")
          .split(/\s+/)
          .map((part) => part.trim())
          .filter((part) => part.length > 0);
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

  private renderTestConnectionButton(setting: Setting, providerId: ProviderId): void {
    setting.addButton((btn) =>
      btn.setButtonText("Test connection").onClick(() => {
        void (async () => {
          btn.setDisabled(true);
          btn.setButtonText("Testing...");
          const res = await this.host.detectAndTestConnection(providerId);
          setting.setDesc(res.summary);
          btn.setDisabled(false);
          btn.setButtonText("Test connection");
        })();
      })
    );
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    const win = process.platform === "win32";
    const mac = process.platform === "darwin";

    return [
      {
        name: "Default provider",
        desc: "Agent used for new conversations. You can switch providers before sending the first message.",
        control: {
          type: "dropdown",
          key: "defaultProviderId",
          options: {
            antigravity: "Antigravity",
            "claude-code": "Claude Code",
            codex: "Codex",
            opencode: "OpenCode",
            custom: "Custom ACP"
          }
        }
      },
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
              placeholder: win ? "C:\\Users\\...\\agy.cmd" : mac ? "/opt/homebrew/bin/agy" : "/usr/bin/agy"
            }
          },
          {
            name: "Antigravity connection test",
            desc: "Verify agy detection and ACP initialization without sending a prompt.",
            render: (setting: Setting) => this.renderTestConnectionButton(setting, "antigravity")
          }
        ]
      },
      {
        type: "group",
        heading: "Claude Code (ACP)",
        items: [
          {
            name: "Claude Code ACP path",
            desc: "Leave blank to auto-detect claude-agent-acp in PATH.",
            control: {
              type: "text",
              key: "claudeCodePath",
              placeholder: win ? "C:\\Users\\...\\claude-agent-acp.cmd" : "claude-agent-acp"
            }
          },
          {
            name: "Allow npx fallback (Claude Code)",
            desc: "Run npx -y @agentclientprotocol/claude-agent-acp when claude-agent-acp is not installed locally.",
            control: {
              type: "toggle",
              key: "claudeCodeAllowNpx"
            }
          },
          {
            name: "Claude Code connection test",
            desc: "Verify claude-agent-acp detection and ACP initialization.",
            render: (setting: Setting) => this.renderTestConnectionButton(setting, "claude-code")
          }
        ]
      },
      {
        type: "group",
        heading: "Codex (ACP)",
        items: [
          {
            name: "Codex ACP path",
            desc: "Leave blank to auto-detect codex-acp in PATH.",
            control: {
              type: "text",
              key: "codexPath",
              placeholder: win ? "C:\\Users\\...\\codex-acp.cmd" : "codex-acp"
            }
          },
          {
            name: "Allow npx fallback (Codex)",
            desc: "Run npx -y @agentclientprotocol/codex-acp when codex-acp is not installed locally.",
            control: {
              type: "toggle",
              key: "codexAllowNpx"
            }
          },
          {
            name: "Codex connection test",
            desc: "Verify codex-acp detection and ACP initialization.",
            render: (setting: Setting) => this.renderTestConnectionButton(setting, "codex")
          }
        ]
      },
      {
        type: "group",
        heading: "OpenCode (ACP)",
        items: [
          {
            name: "OpenCode executable path",
            desc: "Leave blank to auto-detect opencode in PATH or ~/.opencode/bin.",
            control: {
              type: "text",
              key: "opencodePath",
              placeholder: win ? "C:\\Users\\...\\.opencode\\bin\\opencode.exe" : "opencode"
            }
          },
          {
            name: "OpenCode connection test",
            desc: "Verify opencode acp detection and ACP initialization.",
            render: (setting: Setting) => this.renderTestConnectionButton(setting, "opencode")
          }
        ]
      },
      {
        type: "group",
        heading: "Custom ACP Agent",
        items: [
          {
            name: "Custom agent name",
            desc: "Display name shown in the composer and permission prompts.",
            control: {
              type: "text",
              key: "customName",
              placeholder: "Custom ACP"
            }
          },
          {
            name: "Custom executable path",
            desc: "Absolute path or binary name for a compliant ACP agent.",
            control: {
              type: "text",
              key: "customPath",
              placeholder: "/path/to/acp-agent"
            }
          },
          {
            name: "Custom arguments",
            desc: "Space-separated arguments passed when launching the custom ACP process.",
            control: {
              type: "text",
              key: "customArgs",
              placeholder: "acp"
            }
          },
          {
            name: "Custom ACP connection test",
            desc: "Verify the custom ACP binary and initialization.",
            render: (setting: Setting) => this.renderTestConnectionButton(setting, "custom")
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
            desc: "Highest-precedence instructions appended when supported by the provider.",
            control: {
              type: "textarea",
              key: "profileInstructions",
              placeholder: "Optional instructions for your workspace...",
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
