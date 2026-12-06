import {
  AcpAgentCapabilities,
  AcpConfigOption,
  AcpContentBlock,
  AcpInitializeResult,
  AcpPromptResult,
  AcpSessionResult
} from "./acp";
import { MappedAgentEvent } from "../acp/EventMapper";

export interface ProviderAvailability {
  available: boolean;
  executablePath?: string;
  version?: string;
  reason?: string;
}

export interface AgentProfileConfig {
  id: string;
  providerId: string;
  displayName: string;
  executablePath: string;
  args: string[];
  allowNpxFallback?: boolean;
  workingDirectory: string;
  systemPromptAppend?: string;
}

export interface SessionOptions {
  cwd: string;
  additionalDirectories?: string[];
  systemPromptAppend?: string;
}

export type AgentEventListener = (event: MappedAgentEvent) => void;

export interface AgentConnection {
  readonly providerId: string;
  readonly displayName: string;
  initialize(): Promise<AcpInitializeResult>;
  getCapabilities(): AcpAgentCapabilities | null;
  createSession(options: SessionOptions): Promise<AcpSessionResult>;
  resumeSession(sessionId: string, cwd: string): Promise<AcpSessionResult>;
  loadSession(sessionId: string, cwd: string): Promise<AcpSessionResult>;
  forkSession(sessionId: string, cwd: string): Promise<AcpSessionResult>;
  setConfigOption(sessionId: string, configId: string, value: string): Promise<AcpConfigOption[]>;
  sendPrompt(sessionId: string, prompt: AcpContentBlock[]): Promise<AcpPromptResult>;
  cancel(sessionId: string): void;
  respondToPermission(requestId: string | number, optionId: string | null): void;
  closeSession(sessionId: string): Promise<void>;
  onEvent(listener: AgentEventListener): () => void;
  close(): Promise<void>;
}

export interface AgentProvider {
  readonly id: string;
  readonly displayName: string;
  detect(configuredPath?: string, allowNpxFallback?: boolean): Promise<ProviderAvailability>;
  start(config: AgentProfileConfig): Promise<AgentConnection>;
}
