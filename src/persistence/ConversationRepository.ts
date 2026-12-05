import { ChatMessage, Conversation, ConversationStatus } from "../types/domain";
import { WorkspaceDatabase } from "./Database";

interface StoredMessagePayload {
  text: string;
  startedAt?: number;
  completedAt?: number;
  attachments?: ChatMessage["attachments"];
  toolCalls?: ChatMessage["toolCalls"];
  planSteps?: ChatMessage["planSteps"];
  vaultMutations?: ChatMessage["vaultMutations"];
  vaultSnapshots?: ChatMessage["vaultSnapshots"];
  permissions?: ChatMessage["permissions"];
  errorText?: string;
}

export class ConversationRepository {
  private readonly database: WorkspaceDatabase;

  constructor(database: WorkspaceDatabase) {
    this.database = database;
  }

  loadAll(): { conversations: Conversation[]; messagesByConv: Map<string, ChatMessage[]> } {
    const db = this.database.getInstance();
    const conversations: Conversation[] = [];
    const messagesByConv = new Map<string, ChatMessage[]>();

    const convStmt = db.prepare(
      `SELECT id, title, provider_id, profile_id, created_at, updated_at, status,
              working_directory, agent_session_id, archived, metadata_json
       FROM conversations
       ORDER BY updated_at DESC`
    );

    while (convStmt.step()) {
      const row = convStmt.getAsObject() as Record<string, unknown>;
      const meta = JSON.parse(String(row["metadata_json"] ?? "{}")) as {
        modelId?: string;
        thoughtLevel?: string;
        modeId?: string;
        pinned?: boolean;
      };
      const conv: Conversation = {
        id: String(row["id"]),
        title: String(row["title"]),
        providerId: String(row["provider_id"]),
        profileId: String(row["profile_id"]),
        createdAt: Number(row["created_at"]),
        updatedAt: Number(row["updated_at"]),
        status: String(row["status"]) as ConversationStatus,
        workingDirectory: String(row["working_directory"] ?? ""),
        agentSessionId: row["agent_session_id"] ? String(row["agent_session_id"]) : undefined,
        pinned: Boolean(meta.pinned),
        archived: Number(row["archived"] ?? 0) === 1,
        modelId: meta.modelId,
        thoughtLevel: meta.thoughtLevel,
        modeId: meta.modeId
      };
      conversations.push(conv);
      messagesByConv.set(conv.id, []);
    }
    convStmt.free();

    const msgStmt = db.prepare(
      `SELECT id, conversation_id, role, content_json, created_at, sequence
       FROM messages
       ORDER BY sequence ASC`
    );

    while (msgStmt.step()) {
      const row = msgStmt.getAsObject() as Record<string, unknown>;
      const convId = String(row["conversation_id"]);
      const payload = JSON.parse(String(row["content_json"])) as StoredMessagePayload;
      const msg: ChatMessage = {
        id: String(row["id"]),
        conversationId: convId,
        role: String(row["role"]) as ChatMessage["role"],
        text: payload.text ?? "",
        createdAt: Number(row["created_at"]),
        startedAt: payload.startedAt,
        completedAt: payload.completedAt,
        sequence: Number(row["sequence"]),
        attachments: payload.attachments,
        toolCalls: payload.toolCalls,
        planSteps: payload.planSteps,
        vaultMutations: payload.vaultMutations,
        vaultSnapshots: payload.vaultSnapshots,
        permissions: payload.permissions,
        errorText: payload.errorText
      };
      const list = messagesByConv.get(convId);
      if (list) {
        list.push(msg);
      }
    }
    msgStmt.free();

    return { conversations, messagesByConv };
  }

  async saveConversation(conv: Conversation): Promise<void> {
    const db = this.database.getInstance();
    const metaJson = JSON.stringify({
      modelId: conv.modelId,
      thoughtLevel: conv.thoughtLevel,
      modeId: conv.modeId,
      pinned: Boolean(conv.pinned)
    });
    db.run(
      `INSERT INTO conversations (
        id, title, provider_id, profile_id, created_at, updated_at, status,
        working_directory, agent_session_id, archived, metadata_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        updated_at = excluded.updated_at,
        status = excluded.status,
        working_directory = excluded.working_directory,
        agent_session_id = excluded.agent_session_id,
        archived = excluded.archived,
        metadata_json = excluded.metadata_json`,
      [
        conv.id,
        conv.title,
        conv.providerId,
        conv.profileId,
        conv.createdAt,
        conv.updatedAt,
        conv.status,
        conv.workingDirectory,
        conv.agentSessionId ?? null,
        conv.archived ? 1 : 0,
        metaJson
      ]
    );
    await this.database.flush();
  }

  async saveMessage(msg: ChatMessage): Promise<void> {
    const db = this.database.getInstance();
    const contentJson = JSON.stringify({
      text: msg.text,
      startedAt: msg.startedAt,
      completedAt: msg.completedAt,
      attachments: msg.attachments,
      toolCalls: msg.toolCalls,
      planSteps: msg.planSteps,
      vaultMutations: msg.vaultMutations,
      vaultSnapshots: msg.vaultSnapshots,
      permissions: msg.permissions,
      errorText: msg.errorText
    });
    db.run(
      `INSERT INTO messages (id, conversation_id, role, content_json, created_at, sequence)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         content_json = excluded.content_json`,
      [msg.id, msg.conversationId, msg.role, contentJson, msg.createdAt, msg.sequence]
    );
    await this.database.flush();
  }

  async deleteConversation(conversationId: string): Promise<void> {
    const db = this.database.getInstance();
    db.run("DELETE FROM conversations WHERE id = ?", [conversationId]);
    await this.database.flush();
  }

  async deleteMessagesFromSequence(conversationId: string, minSequence: number): Promise<void> {
    const db = this.database.getInstance();
    db.run("DELETE FROM messages WHERE conversation_id = ? AND sequence >= ?", [
      conversationId,
      minSequence
    ]);
    await this.database.flush();
  }

  exportAsMarkdown(conv: Conversation, messages: ChatMessage[]): string {
    const lines: string[] = [
      `## ${conv.title}`,
      "",
      `- **Provider:** ${conv.providerId}`,
      `- **Created:** ${new Date(conv.createdAt).toISOString()}`,
      "",
      "---",
      ""
    ];
    for (const msg of messages) {
      lines.push(`### ${msg.role.toUpperCase()}`);
      lines.push("");
      if (msg.text) lines.push(msg.text);
      if (msg.errorText) lines.push(`> Error: ${msg.errorText}`);
      lines.push("");
    }
    return lines.join("\n");
  }
}
