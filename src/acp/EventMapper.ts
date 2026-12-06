import { AcpRequestPermissionParams, AcpSessionUpdateParams, AcpToolCallContent } from "../types/acp";
import { PermissionOptionItem, PlanStepItem, SessionConfigOption, SlashCommandItem, ToolCallItem } from "../types/domain";

export type MappedAgentEvent =
  | { type: "message_chunk"; sessionId: string; text: string }
  | { type: "tool_call"; sessionId: string; toolCall: ToolCallItem }
  | { type: "plan"; sessionId: string; steps: PlanStepItem[] }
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

export function computeLineDiffStats(
  oldText: string,
  newText: string
): { addedLines: number; removedLines: number; formattedDiff: string } {
  const oldLines = oldText.length === 0 ? [] : oldText.split("\n");
  const newLines = newText.length === 0 ? [] : newText.split("\n");

  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }

  let oldEnd = oldLines.length - 1;
  let newEnd = newLines.length - 1;
  while (oldEnd >= prefix && newEnd >= prefix && oldLines[oldEnd] === newLines[newEnd]) {
    oldEnd--;
    newEnd--;
  }

  const removedSlice = oldLines.slice(prefix, oldEnd + 1);
  const addedSlice = newLines.slice(prefix, newEnd + 1);

  const formattedLines = [
    ...removedSlice.map((line) => `- ${line}`),
    ...addedSlice.map((line) => `+ ${line}`)
  ];

  return {
    addedLines: addedSlice.length,
    removedLines: removedSlice.length,
    formattedDiff: formattedLines.join("\n")
  };
}

export function computeStatsFromRawInput(
  rawInput: unknown
): { addedLines: number; removedLines: number } | null {
  if (!rawInput) return null;
  let obj: Record<string, unknown> | null = null;
  if (typeof rawInput === "string") {
    try {
      obj = JSON.parse(rawInput) as Record<string, unknown>;
    } catch {
      return null;
    }
  } else if (typeof rawInput === "object") {
    obj = rawInput as Record<string, unknown>;
  }
  if (!obj) return null;

  const content =
    typeof obj["Content"] === "string"
      ? obj["Content"]
      : typeof obj["content"] === "string"
        ? obj["content"]
        : null;
  if (content !== null) {
    const trimmed = content.endsWith("\n") ? content.slice(0, -1) : content;
    const lineCount = trimmed.length === 0 ? 0 : trimmed.split("\n").length;
    return { addedLines: lineCount, removedLines: 0 };
  }

  if (typeof obj["Target"] === "string" && typeof obj["Replacement"] === "string") {
    const stats = computeLineDiffStats(obj["Target"], obj["Replacement"]);
    return { addedLines: stats.addedLines, removedLines: stats.removedLines };
  }

  const oldPair =
    typeof obj["oldString"] === "string" && typeof obj["newString"] === "string"
      ? [obj["oldString"], obj["newString"]]
      : typeof obj["old_string"] === "string" && typeof obj["new_string"] === "string"
        ? [obj["old_string"], obj["new_string"]]
        : typeof obj["oldText"] === "string" && typeof obj["newText"] === "string"
          ? [obj["oldText"], obj["newText"]]
          : null;
  if (oldPair) {
    const stats = computeLineDiffStats(oldPair[0]!, oldPair[1]!);
    return { addedLines: stats.addedLines, removedLines: stats.removedLines };
  }

  if (Array.isArray(obj["Edits"])) {
    let addedLines = 0;
    let removedLines = 0;
    let matched = false;
    for (const edit of obj["Edits"] as Array<Record<string, unknown>>) {
      if (typeof edit["Target"] === "string" && typeof edit["Replacement"] === "string") {
        matched = true;
        const stats = computeLineDiffStats(edit["Target"], edit["Replacement"]);
        addedLines += stats.addedLines;
        removedLines += stats.removedLines;
      }
    }
    if (matched) return { addedLines, removedLines };
  }

  return null;
}

function extractToolOutputs(content: unknown): {
  outputText?: string;
  diffText?: string;
  addedLines?: number;
  removedLines?: number;
} {
  if (!Array.isArray(content)) return {};
  const outputs: string[] = [];
  const diffs: string[] = [];
  let totalAdded = 0;
  let totalRemoved = 0;
  let hasDiff = false;

  for (const item of content as AcpToolCallContent[]) {
    if (item.type === "diff" && (typeof item.oldText === "string" || typeof item.newText === "string")) {
      hasDiff = true;
      const stats = computeLineDiffStats(item.oldText ?? "", item.newText ?? "");
      totalAdded += stats.addedLines;
      totalRemoved += stats.removedLines;
      const header = item.path ? `--- ${item.path}\n+++ ${item.path}\n` : "";
      diffs.push(`${header}${stats.formattedDiff}`);
    } else if (item.type === "content" && item.content?.text) {
      outputs.push(item.content.text);
    } else if (typeof item.text === "string") {
      outputs.push(item.text);
    }
  }

  return {
    outputText: outputs.length > 0 ? outputs.join("\n") : undefined,
    diffText: diffs.length > 0 ? diffs.join("\n\n") : undefined,
    addedLines: hasDiff ? totalAdded : undefined,
    removedLines: hasDiff ? totalRemoved : undefined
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
      const { outputText, diffText, addedLines, removedLines } = extractToolOutputs(update.content);
      const rawStats =
        addedLines === undefined && removedLines === undefined
          ? computeStatsFromRawInput(update.rawInput)
          : null;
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
          diffText,
          addedLines: addedLines ?? rawStats?.addedLines,
          removedLines: removedLines ?? rawStats?.removedLines
        }
      };
    }

    case "plan": {
      const rawEntries = (update["entries"] as Array<{ content?: string; status?: string }> | undefined) ?? [];
      const steps: PlanStepItem[] = rawEntries
        .filter((e) => typeof e.content === "string" && e.content.trim().length > 0)
        .map((e) => ({
          content: String(e.content),
          status:
            e.status === "completed"
              ? "completed"
              : e.status === "in_progress"
                ? "in_progress"
                : "pending"
        }));
      return { type: "plan", sessionId, steps };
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
