import { AcpClient } from "../acp/AcpClient";
import { ProcessManager } from "../acp/ProcessManager";
import { DiagnosticsService } from "../services/DiagnosticsService";
import { AgentConnection, AgentProfileConfig, AgentProvider, ProviderAvailability } from "../types/provider";

export class AntigravityProvider implements AgentProvider {
  readonly id = "antigravity";
  readonly displayName = "Antigravity";

  private readonly processManager: ProcessManager;
  private readonly diagnostics: DiagnosticsService;

  constructor(processManager: ProcessManager, diagnostics: DiagnosticsService) {
    this.processManager = processManager;
    this.diagnostics = diagnostics;
  }

  async detect(configuredPath?: string): Promise<ProviderAvailability> {
    const executablePath = await this.processManager.resolveExecutable("agy", configuredPath);
    if (!executablePath) {
      return {
        available: false,
        reason: "Could not locate agy executable in PATH or standard Linux, macOS, and Windows install locations."
      };
    }

    const version = await this.processManager.getVersion(executablePath);
    return {
      available: true,
      executablePath,
      version: version ?? "unknown"
    };
  }

  async start(config: AgentProfileConfig): Promise<AgentConnection> {
    const resolved = await this.processManager.resolveExecutable("agy", config.executablePath);
    if (!resolved) {
      throw new Error(
        "Antigravity CLI (agy) was not found. Install Antigravity CLI or set the executable path in Settings."
      );
    }

    const args = config.args.length > 0 ? config.args : ["acp"];
    const managed = this.processManager.spawnAcp(resolved, args, config.workingDirectory);
    return new AcpClient(this.id, this.displayName, managed, this.diagnostics);
  }
}
