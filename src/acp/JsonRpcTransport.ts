import { Readable, Writable } from "stream";
import { JsonRpcError, JsonRpcNotification, JsonRpcRequest, JsonRpcResponse } from "../types/acp";

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  method: string;
}

export type IncomingRequestHandler = (id: number | string, method: string, params: unknown) => void;
export type NotificationHandler = (method: string, params: unknown) => void;
export type TransportErrorHandler = (error: Error) => void;

export class JsonRpcTransport {
  private readonly stdin: Writable;
  private readonly stdout: Readable;
  private nextId = 1;
  private buffer = "";
  private closed = false;
  private readonly pending = new Map<number | string, PendingRequest>();

  private onIncomingRequest: IncomingRequestHandler | null = null;
  private onNotification: NotificationHandler | null = null;
  private onError: TransportErrorHandler | null = null;

  constructor(stdin: Writable, stdout: Readable) {
    this.stdin = stdin;
    this.stdout = stdout;
    this.stdout.setEncoding("utf8");
    this.stdout.on("data", (chunk: string) => this.handleChunk(chunk));
    this.stdout.on("close", () => this.rejectAllPending(new Error("ACP stdout stream closed.")));
    this.stdout.on("error", (err: Error) => this.onError?.(err));
  }

  setHandlers(handlers: {
    onIncomingRequest?: IncomingRequestHandler;
    onNotification?: NotificationHandler;
    onError?: TransportErrorHandler;
  }): void {
    this.onIncomingRequest = handlers.onIncomingRequest ?? null;
    this.onNotification = handlers.onNotification ?? null;
    this.onError = handlers.onError ?? null;
  }

  request<T>(method: string, params?: unknown): Promise<T> {
    if (this.closed) {
      return Promise.reject(new Error(`Transport closed before request "${method}".`));
    }
    const id = this.nextId++;
    const payload: JsonRpcRequest = {
      jsonrpc: "2.0",
      id,
      method,
      ...(params !== undefined ? { params } : {})
    };
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        method
      });
      this.writeLine(payload);
    });
  }

  notify(method: string, params?: unknown): void {
    if (this.closed) return;
    const payload: JsonRpcNotification = {
      jsonrpc: "2.0",
      method,
      ...(params !== undefined ? { params } : {})
    };
    this.writeLine(payload);
  }

  respond(id: number | string, result: unknown): void {
    if (this.closed) return;
    const payload: JsonRpcResponse = {
      jsonrpc: "2.0",
      id,
      result
    };
    this.writeLine(payload);
  }

  respondError(id: number | string, error: JsonRpcError): void {
    if (this.closed) return;
    const payload: JsonRpcResponse = {
      jsonrpc: "2.0",
      id,
      error
    };
    this.writeLine(payload);
  }

  close(): void {
    this.closed = true;
    this.rejectAllPending(new Error("ACP transport closed."));
    try {
      this.stdin.end();
    } catch {
      // Ignore already-closed stdin.
    }
  }

  private writeLine(message: unknown): void {
    const line = JSON.stringify(message) + "\n";
    this.stdin.write(line);
  }

  private handleChunk(chunk: string): void {
    this.buffer += chunk;
    let newlineIndex = this.buffer.indexOf("\n");
    while (newlineIndex !== -1) {
      const line = this.buffer.slice(0, newlineIndex).trim();
      this.buffer = this.buffer.slice(newlineIndex + 1);
      if (line.length > 0) {
        this.dispatchLine(line);
      }
      newlineIndex = this.buffer.indexOf("\n");
    }
  }

  private dispatchLine(line: string): void {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(line) as Record<string, unknown>;
    } catch {
      this.onError?.(new Error(`Malformed JSON-RPC line from agent: ${line.slice(0, 120)}`));
      return;
    }

    const id = parsed["id"] as number | string | undefined;
    const method = parsed["method"] as string | undefined;

    if (id !== undefined && method === undefined) {
      const entry = this.pending.get(id);
      if (!entry) return;
      this.pending.delete(id);
      if (parsed["error"]) {
        const errObj = parsed["error"] as JsonRpcError;
        entry.reject(new Error(`ACP ${entry.method} failed (${errObj.code}): ${errObj.message}`));
      } else {
        entry.resolve(parsed["result"]);
      }
      return;
    }

    if (id !== undefined && method !== undefined) {
      this.onIncomingRequest?.(id, method, parsed["params"]);
      return;
    }

    if (method !== undefined) {
      this.onNotification?.(method, parsed["params"]);
    }
  }

  private rejectAllPending(error: Error): void {
    for (const [id, entry] of this.pending.entries()) {
      this.pending.delete(id);
      entry.reject(error);
    }
  }
}
