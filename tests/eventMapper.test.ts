import { describe, expect, it } from "vitest";
import {
  computeLineDiffStats,
  computeStatsFromRawInput,
  mapPermissionRequest,
  mapSessionUpdate
} from "../src/acp/EventMapper";
import { sanitizeLogMessage } from "../src/services/DiagnosticsService";

describe("EventMapper", () => {
  it("maps agent_message_chunk with sessionId", () => {
    const mapped = mapSessionUpdate({
      sessionId: "sess-1",
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Hello world" }
      }
    });
    expect(mapped).toEqual({
      type: "message_chunk",
      sessionId: "sess-1",
      text: "Hello world"
    });
  });

  it("maps tool_call_update with diff output", () => {
    const mapped = mapSessionUpdate({
      sessionId: "sess-2",
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: "tc-99",
        title: "Edit note",
        status: "completed",
        locations: [{ path: "Inbox/test.md" }],
        content: [
          {
            type: "diff",
            path: "Inbox/test.md",
            oldText: "old line",
            newText: "new line"
          }
        ]
      }
    });
    expect(mapped?.type).toBe("tool_call");
    if (mapped?.type === "tool_call") {
      expect(mapped.sessionId).toBe("sess-2");
      expect(mapped.toolCall.status).toBe("completed");
      expect(mapped.toolCall.locations).toEqual(["Inbox/test.md"]);
      expect(mapped.toolCall.diffText).toContain("+ new line");
      expect(mapped.toolCall.addedLines).toBe(1);
      expect(mapped.toolCall.removedLines).toBe(1);
    }
  });

  it("computes exact line diff stats and maps plan entries", () => {
    const stats = computeLineDiffStats("a\nb\nc", "a\nx\ny\nc");
    expect(stats.addedLines).toBe(2);
    expect(stats.removedLines).toBe(1);

    const planEvent = mapSessionUpdate({
      sessionId: "sess-plan",
      update: {
        sessionUpdate: "plan",
        entries: [
          { content: "Step one", status: "completed" },
          { content: "Step two", status: "in_progress" }
        ]
      }
    });
    expect(planEvent).toEqual({
      type: "plan",
      sessionId: "sess-plan",
      steps: [
        { content: "Step one", status: "completed" },
        { content: "Step two", status: "in_progress" }
      ]
    });
  });

  it("maps permission request preserving exact provider options", () => {
    const mapped = mapPermissionRequest(42, {
      sessionId: "sess-3",
      toolCall: {
        toolCallId: "tc-1",
        title: "Run shell command",
        rawInput: { command: "ls -la" }
      },
      options: [
        { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
        { optionId: "reject_once", name: "Deny", kind: "reject_once" }
      ]
    });

    expect(mapped.type).toBe("permission_request");
    if (mapped.type === "permission_request") {
      expect(mapped.requestId).toBe(42);
      expect(mapped.options).toHaveLength(2);
      expect(mapped.options[0]?.optionId).toBe("allow_once");
    }
  });

  it("computes line stats from OpenCode oldString/newString and Claude old_string/new_string", () => {
    expect(computeStatsFromRawInput({ oldString: "a\nb", newString: "a\nc\nd" })).toEqual({
      addedLines: 2,
      removedLines: 1
    });
    expect(computeStatsFromRawInput({ old_string: "x", new_string: "x\ny" })).toEqual({
      addedLines: 1,
      removedLines: 0
    });
  });
});

describe("DiagnosticsService sanitization", () => {
  it("redacts Bearer tokens and API keys", () => {
    const raw = 'Authorization: Bearer ya29.secretToken123 apiKey="AIzaSyDummyKeyValue1234567890"';
    const clean = sanitizeLogMessage(raw);
    expect(clean).not.toContain("ya29.secretToken123");
    expect(clean).not.toContain("AIzaSyDummyKeyValue1234567890");
    expect(clean).toContain("[REDACTED]");
  });
});
