import { AcpRequestPermissionParams, AcpSessionUpdateParams, AcpToolCallContent } from "../types/acp";
import { PermissionOptionItem, SessionConfigOption, SlashCommandItem, ToolCallItem } from "../types/domain";

export type MappedAgentEvent =
  | { type: "message_chunk"; sessionId: string; text: string }
  | { type: "tool_call"; sessionId: string; toolCall: ToolCallItem }
  | { type: "session_title"; sessionId: string; title: string }
  | { type: "available_commands"; sessionId: string; commands: SlashCommandItem[] }
  | { type: "config_options"; sessionId: string; configOptions: SessionConfigOption[] }
  | {
      type: "permission_request";
      sessionId: string;
      requestId: string | number;
      toolCallId: string;
      title: string;
      detail: string;
      options: PermissionOptionItem[];
    };

function mapToolStatus(status?: string): ToolCallItem["status"] {
  if (status === "completed") return "completed";
  if (status === "failed" || status === "error") return "failed";
  if (status === "in_progress" || status === "running") return "in_progress";
  return "pending";
}

function extractToolOutputs(content: unknown): { outputText?: string; diffText?: string } {
  if (!Array.isArray(content)) return {};
  const outputs: string[] = [];
  const diffs: string[] = [];

  for (const item of content as AcpToolCallContent[]) {
    if (item.type === "diff" && typeof item.oldText === "string" && typeof item.newText === "string") {
      const header = item.path ? `--- ${item.path}\n+++ ${item.path}\n` : "";
      diffs.push(`${header}- ${item.oldText}\n+ ${item.newText}`);
    } else if (item.type === "content" && item.content?.text) {
      outputs.push(item.content.text);
    } else if (typeof item.text === "string") {
      outputs.push(item.text);
    }
  }

  return {
    outputText: outputs.length > 0 ? outputs.join("\n") : undefined,
    diffText: diffs.length > 0 ? diffs.join("\n\n") : undefined
  };
}

export function mapSessionUpdate(params: AcpSessionUpdateParams): MappedAgentEvent | null {
  const { sessionId, update } = params;
  if (!sessionId || !update || !update.sessionUpdate) {
    return null;
  }

  switch (update.sessionUpdate) {
    case "agent_message_chunk": {
      const content = update.content as { type?: string; text?: string } | undefined;
      if (content && typeof content.text === "string" && content.text.length > 0) {
        return { type: "message_chunk", sessionId, text: content.text };
      }
      return null;
    }

    case "tool_call":
    case "tool_call_update": {
      const toolCallId = update.toolCallId ?? `tool-${Date.now()}`;
      const locations = Array.isArray(update.locations)
        ? update.locations.map((l) => l.path).filter((p): p is string => Boolean(p))
        : undefined;
      const { outputText, diffText } = extractToolOutputs(update.content);
      const rawOutputText =
        !outputText && update.rawOutput !== undefined ? JSON.stringify(update.rawOutput, null, 2) : outputText;

      return {
        type: "tool_call",
        sessionId,
        toolCall: {
          id: toolCallId,
          title: update.title ?? update.kind ?? "Tool call",
          kind: update.kind,
          status: mapToolStatus(update.status),
          locations,
          rawInput: update.rawInput !== undefined ? JSON.stringify(update.rawInput, null, 2) : undefined,
          outputText: rawOutputText,
          diffText
        }
      };
    }

    case "session_info_update": {
      const title =
        typeof update.title === "string"
          ? update.title
          : typeof update.titleUpdate === "string"
            ? update.titleUpdate
            : null;
      if (title) {
        return { type: "session_title", sessionId, title };
      }
      return null;
    }

    case "available_commands_update": {
      const commands = (update.availableCommands ?? []).map((cmd) => ({
        name: cmd.name,
        description: cmd.description ?? "",
        inputHint: cmd.input?.hint
      }));
      return { type: "available_commands", sessionId, commands };
    }

    case "config_option_update": {
      if (Array.isArray(update.configOptions)) {
        return {
          type: "config_options",
          sessionId,
          configOptions: update.configOptions.map((c) => ({
            id: c.id,
            name: c.name,
            category: c.category,
            currentValue: c.currentValue,
            options: c.options
          }))
        };
      }
      return null;
    }

    default:
      return null;
  }
}

export function mapPermissionRequest(
  requestId: string | number,
  params: AcpRequestPermissionParams
): MappedAgentEvent {
  const toolTitle = params.toolCall?.title ?? params.toolCall?.kind ?? "Action requires approval";
  const locations = (params.toolCall?.locations ?? [])
    .map((l) => l.path)
    .filter((p): p is string => Boolean(p));
  const detailParts: string[] = [];
  if (locations.length > 0) {
    detailParts.push(`Target: ${locations.join(", ")}`);
  }
  if (params.toolCall?.rawInput !== undefined) {
    detailParts.push(JSON.stringify(params.toolCall.rawInput, null, 2));
  }

  return {
    type: "permission_request",
    sessionId: params.sessionId,
    requestId,
    toolCallId: params.toolCall?.toolCallId ?? String(requestId),
    title: toolTitle,
    detail: detailParts.join("\n"),
    options: params.options.map((o) => ({
      optionId: o.optionId,
      name: o.name,
      kind: o.kind
    }))
  };
}
