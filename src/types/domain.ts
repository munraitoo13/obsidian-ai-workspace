export type AutonomyMode = "autonomous" | "assisted" | "approval" | "plan";

export type ProviderId = "antigravity" | "claude-code" | "codex" | "opencode" | "custom";

export interface ProviderProfileSettings {
  executablePath: string;
  args: string[];
  allowNpxFallback?: boolean;
  displayName?: string;
}

export type ConversationStatus =
  | "idle"
  | "connecting"
  | "ready"
  | "thinking"
  | "running_tools"
  | "waiting_approval"
  | "completed"
  | "cancelled"
  | "failed";

export interface PluginSettings {
  defaultProviderId: ProviderId;
  providers: Record<ProviderId, ProviderProfileSettings>;
  antigravityPath: string;
  antigravityArgs: string[];
  defaultWorkingDirectory: string;
  autonomyPreference: AutonomyMode;
  defaultModelId: string;
  defaultThoughtLevel: string;
  excludedPaths: string[];
  exclusionsPrompted: boolean;
  instructionFilenames: string[];
  profileInstructions: string;
  sendOnEnter: boolean;
  retentionDays: number;
  developerDiagnosticsMode: boolean;
  lastActiveConversationId?: string | null;
  cachedConfigOptions?: SessionConfigOption[];
  cachedSlashCommands?: SlashCommandItem[];
  cachedConfigOptionsByProvider?: Record<string, SessionConfigOption[]>;
  cachedSlashCommandsByProvider?: Record<string, SlashCommandItem[]>;
}

export const DEFAULT_TECHNICAL_EXCLUSIONS: string[] = [
  ".git",
  "node_modules"
];

export const DEFAULT_PROVIDERS: Record<ProviderId, ProviderProfileSettings> = {
  antigravity: {
    executablePath: "",
    args: ["acp"]
  },
  "claude-code": {
    executablePath: "",
    args: [],
    allowNpxFallback: false
  },
  codex: {
    executablePath: "",
    args: [],
    allowNpxFallback: false
  },
  opencode: {
    executablePath: "",
    args: ["acp"]
  },
  custom: {
    executablePath: "",
    args: [],
    displayName: "Custom ACP"
  }
};

export const DEFAULT_SETTINGS: PluginSettings = {
  defaultProviderId: "antigravity",
  providers: {
    antigravity: { ...DEFAULT_PROVIDERS.antigravity },
    "claude-code": { ...DEFAULT_PROVIDERS["claude-code"] },
    codex: { ...DEFAULT_PROVIDERS.codex },
    opencode: { ...DEFAULT_PROVIDERS.opencode },
    custom: { ...DEFAULT_PROVIDERS.custom }
  },
  antigravityPath: "",
  antigravityArgs: ["acp"],
  defaultWorkingDirectory: "",
  autonomyPreference: "autonomous",
  defaultModelId: "",
  defaultThoughtLevel: "",
  excludedPaths: [...DEFAULT_TECHNICAL_EXCLUSIONS],
  exclusionsPrompted: false,
  instructionFilenames: ["AGENTS.md"],
  profileInstructions: "",
  sendOnEnter: true,
  retentionDays: 7,
  developerDiagnosticsMode: false
};

export interface AttachmentRecord {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  vaultPath?: string;
  localPath?: string;
  kind: "image" | "text" | "vault_note" | "unsupported";
  previewDataUrl?: string;
}

export interface ToolCallItem {
  id: string;
  title: string;
  kind?: string;
  status: "pending" | "in_progress" | "completed" | "failed";
  locations?: string[];
  rawInput?: string;
  outputText?: string;
  diffText?: string;
  addedLines?: number;
  removedLines?: number;
}

export interface PlanStepItem {
  content: string;
  status: "pending" | "in_progress" | "completed";
}

export interface VaultMutationRecord {
  vaultPath: string;
  action: "created" | "edited" | "deleted";
  addedLines?: number;
  removedLines?: number;
  timestamp: number;
}

export interface VaultSnapshotEntry {
  vaultPath: string;
  existedBefore: boolean;
  previousContent?: string;
}

export interface PermissionOptionItem {
  optionId: string;
  name: string;
  kind?: string;
}

export interface PermissionPromptItem {
  requestId: string;
  sessionId: string;
  toolCallId: string;
  title: string;
  detail: string;
  providerName: string;
  options: PermissionOptionItem[];
  status: "pending" | "resolved" | "cancelled";
  selectedOptionId?: string;
}

export interface ChatMessage {
  id: string;
  conversationId: string;
  role: "user" | "assistant" | "system";
  text: string;
  createdAt: number;
  startedAt?: number;
  completedAt?: number;
  sequence: number;
  attachments?: AttachmentRecord[];
  toolCalls?: ToolCallItem[];
  planSteps?: PlanStepItem[];
  vaultMutations?: VaultMutationRecord[];
  vaultSnapshots?: VaultSnapshotEntry[];
  permissions?: PermissionPromptItem[];
  errorText?: string;
}

export interface Conversation {
  id: string;
  title: string;
  providerId: string;
  profileId: string;
  createdAt: number;
  updatedAt: number;
  status: ConversationStatus;
  workingDirectory: string;
  agentSessionId?: string;
  modelId?: string;
  thoughtLevel?: string;
  modeId?: string;
  pinned?: boolean;
  archived: boolean;
  resumeWarning?: string;
}

export interface SessionConfigOption {
  id: string;
  name: string;
  category: string;
  currentValue: string;
  options: Array<{ value: string; name: string; description?: string }>;
}

export interface SlashCommandItem {
  name: string;
  description: string;
  inputHint?: string;
}

export interface DiagnosticsEntry {
  timestamp: number;
  level: "info" | "warn" | "error";
  source: string;
  message: string;
}
