export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: number | string;
  method: string;
  params?: unknown;
}

export interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: unknown;
}

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string;
  result?: unknown;
  error?: JsonRpcError;
}

export interface AcpPromptCapabilities {
  image?: boolean;
  audio?: boolean;
  embeddedContext?: boolean;
}

export interface AcpAgentCapabilities {
  loadSession?: boolean;
  promptCapabilities?: AcpPromptCapabilities;
  sessionCapabilities?: {
    resume?: Record<string, unknown>;
    close?: Record<string, unknown>;
    load?: Record<string, unknown>;
    list?: Record<string, unknown>;
    additionalDirectories?: Record<string, unknown>;
    fork?: Record<string, unknown>;
  };
  _meta?: {
    antigravity?: {
      tier?: boolean;
      systemPrompt?: {
        append?: boolean;
      };
    };
  };
}

export interface AcpInitializeResult {
  protocolVersion: number;
  agentCapabilities: AcpAgentCapabilities;
  agentInfo?: {
    name: string;
    version: string;
  };
  authMethods?: Array<{
    id: string;
    name: string;
    description?: string;
  }>;
}

export interface AcpConfigOptionChoice {
  value: string;
  name: string;
  description?: string;
}

export interface AcpConfigOption {
  id: string;
  name: string;
  category: string;
  type: string;
  currentValue: string;
  options: AcpConfigOptionChoice[];
}

export interface AcpSessionResult {
  sessionId: string;
  configOptions?: AcpConfigOption[];
  models?: {
    availableModels?: Array<{ modelId: string; name: string }>;
    currentModelId?: string;
  };
  modes?: {
    currentModeId?: string;
    availableModes?: Array<{ id: string; name: string; description?: string }>;
  };
}

export type AcpContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string }
  | { type: "resource"; resource: { uri: string; mimeType?: string; text?: string } }
  | { type: "resource_link"; uri: string; name: string; mimeType?: string };

export interface AcpPromptResult {
  stopReason: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
  };
}

export interface AcpToolCallContent {
  type?: string;
  text?: string;
  path?: string;
  oldText?: string;
  newText?: string;
  content?: { type?: string; text?: string };
}

export interface AcpSessionUpdateParams {
  sessionId: string;
  update: {
    sessionUpdate: string;
    content?: { type?: string; text?: string } | AcpToolCallContent[];
    toolCallId?: string;
    title?: string;
    kind?: string;
    status?: string;
    locations?: Array<{ path?: string; line?: number }>;
    rawInput?: unknown;
    rawOutput?: unknown;
    availableCommands?: Array<{
      name: string;
      description?: string;
      input?: { hint?: string };
    }>;
    titleUpdate?: string;
    configOptions?: AcpConfigOption[];
    [key: string]: unknown;
  };
}

export interface AcpRequestPermissionParams {
  sessionId: string;
  toolCall?: {
    toolCallId?: string;
    title?: string;
    kind?: string;
    rawInput?: unknown;
    locations?: Array<{ path?: string }>;
  };
  options: Array<{
    optionId: string;
    name: string;
    kind?: string;
  }>;
}
