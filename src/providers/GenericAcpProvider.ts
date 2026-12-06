import { AcpClient } from "../acp/AcpClient";
import { ProcessManager } from "../acp/ProcessManager";
import { DiagnosticsService } from "../services/DiagnosticsService";
import { ProviderId } from "../types/domain";
import {
  AgentConnection,
  AgentProfileConfig,
  AgentProvider,
  ProviderAvailability
} from "../types/provider";

export interface AcpProviderDescriptor {
  id: ProviderId;
  displayName: string;
  binaryName: string;
  parentBinaryName?: string;
  defaultArgs: string[];
  npxPackage?: string;
  installHint: string;
}

export const BUILT_IN_PROVIDER_DESCRIPTORS: AcpProviderDescriptor[] = [
  {
    id: "antigravity",
    displayName: "Antigravity",
    binaryName: "agy",
    defaultArgs: ["acp"],
    installHint:
      "Could not locate agy executable in PATH or standard Linux, macOS, and Windows install locations."
  },
  {
    id: "claude-code",
    displayName: "Claude Code",
    binaryName: "claude-agent-acp",
    parentBinaryName: "claude",
    defaultArgs: [],
    npxPackage: "@agentclientprotocol/claude-agent-acp",
    installHint:
      "Could not locate claude-agent-acp. Install @agentclientprotocol/claude-agent-acp globally or enable npx fallback in Settings."
  },
  {
    id: "codex",
    displayName: "Codex",
    binaryName: "codex-acp",
    parentBinaryName: "codex",
    defaultArgs: [],
    npxPackage: "@agentclientprotocol/codex-acp",
    installHint:
      "Could not locate codex-acp. Install @agentclientprotocol/codex-acp globally or enable npx fallback in Settings."
  },
  {
    id: "opencode",
    displayName: "OpenCode",
    binaryName: "opencode",
    defaultArgs: ["acp"],
    installHint:
      "Could not locate opencode executable. Install OpenCode or set its executable path in Settings."
  },
  {
    id: "custom",
    displayName: "Custom ACP",
    binaryName: "",
    defaultArgs: [],
    installHint: "Set the Custom ACP executable path in Settings."
  }
];

export class GenericAcpProvider implements AgentProvider {
  readonly id: ProviderId;
  readonly displayName: string;
  private readonly descriptor: AcpProviderDescriptor;
  protected readonly processManager: ProcessManager;
  protected readonly diagnostics: DiagnosticsService;

  constructor(
    descriptor: AcpProviderDescriptor,
    processManager: ProcessManager,
    diagnostics: DiagnosticsService
  ) {
    this.id = descriptor.id;
    this.displayName = descriptor.displayName;
    this.descriptor = descriptor;
    this.processManager = processManager;
    this.diagnostics = diagnostics;
  }

  async detect(configuredPath?: string, allowNpxFallback = false): Promise<ProviderAvailability> {
    const trimmed = configuredPath?.trim() ?? "";
    if (!this.descriptor.binaryName && !trimmed) {
      return {
        available: false,
        reason: this.descriptor.installHint
      };
    }

    const binaryToResolve = this.descriptor.binaryName || trimmed;
    const executablePath = await this.processManager.resolveExecutable(binaryToResolve, trimmed);
    if (executablePath) {
      const version = await this.processManager.getVersion(executablePath);
      return {
        available: true,
        executablePath,
        version: version ?? "unknown"
      };
    }

    if (allowNpxFallback && this.descriptor.npxPackage) {
      if (this.descriptor.parentBinaryName) {
        const parentPath = await this.processManager.resolveExecutable(this.descriptor.parentBinaryName);
        if (!parentPath) {
          return {
            available: false,
            reason: this.descriptor.installHint
          };
        }
      }
      const npxPath = await this.processManager.resolveExecutable("npx");
      if (npxPath) {
        return {
          available: true,
          executablePath: npxPath,
          version: `npx (${this.descriptor.npxPackage})`
        };
      }
    }

    return {
      available: false,
      reason: this.descriptor.installHint
    };
  }

  async start(config: AgentProfileConfig): Promise<AgentConnection> {
    const configured = config.executablePath?.trim() ?? "";
    if (!this.descriptor.binaryName && !configured) {
      throw new Error(this.descriptor.installHint);
    }

    const args = config.args.length > 0 ? config.args : [...this.descriptor.defaultArgs];
    const binaryToResolve = this.descriptor.binaryName || configured;
    const resolved = await this.processManager.resolveExecutable(binaryToResolve, configured);

    if (resolved) {
      const managed = this.processManager.spawnAcp(resolved, args, config.workingDirectory);
      return new AcpClient(this.id, config.displayName || this.displayName, managed, this.diagnostics);
    }

    if (config.allowNpxFallback && this.descriptor.npxPackage) {
      const npxPath = await this.processManager.resolveExecutable("npx");
      if (npxPath) {
        const npxArgs = ["-y", this.descriptor.npxPackage, ...args];
        const managed = this.processManager.spawnAcp(npxPath, npxArgs, config.workingDirectory);
        return new AcpClient(this.id, config.displayName || this.displayName, managed, this.diagnostics);
      }
    }

    throw new Error(this.descriptor.installHint);
  }
}

export function createBuiltInProviders(
  processManager: ProcessManager,
  diagnostics: DiagnosticsService
): GenericAcpProvider[] {
  return BUILT_IN_PROVIDER_DESCRIPTORS.map(
    (descriptor) => new GenericAcpProvider(descriptor, processManager, diagnostics)
  );
}
