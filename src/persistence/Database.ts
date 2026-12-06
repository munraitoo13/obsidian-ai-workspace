import fs from "fs";
import path from "path";
import initSqlJs, { Database as SqlJsDatabase, SqlJsStatic } from "sql.js";
import { DiagnosticsService } from "../services/DiagnosticsService";
import { runMigrations } from "./migrations";

declare const __SQL_WASM_BASE64__: string | undefined;

export class WorkspaceDatabase {
  private readonly dbFilePath: string;
  private readonly wasmFilePath: string | null;
  private readonly diagnostics: DiagnosticsService;
  private sql: SqlJsStatic | null = null;
  private db: SqlJsDatabase | null = null;
  private flushQueue: Promise<void> = Promise.resolve();

  constructor(dbFilePath: string, wasmFilePath: string | null, diagnostics: DiagnosticsService) {
    this.dbFilePath = dbFilePath;
    this.wasmFilePath = wasmFilePath;
    this.diagnostics = diagnostics;
  }

  async open(): Promise<void> {
    await fs.promises.mkdir(path.dirname(this.dbFilePath), { recursive: true });
    let wasmBinary: Buffer;
    if (typeof __SQL_WASM_BASE64__ === "string" && __SQL_WASM_BASE64__.length > 0) {
      wasmBinary = Buffer.from(__SQL_WASM_BASE64__, "base64");
    } else if (this.wasmFilePath) {
      wasmBinary = await fs.promises.readFile(this.wasmFilePath);
    } else {
      throw new Error("Missing sql.js WASM binary.");
    }
    const arrayBuf = new Uint8Array(wasmBinary).buffer;
    this.sql = await initSqlJs({ wasmBinary: arrayBuf });

    if (fs.existsSync(this.dbFilePath)) {
      try {
        const fileData = await fs.promises.readFile(this.dbFilePath);
        this.db = new this.sql.Database(fileData);
        this.db.exec("PRAGMA foreign_keys = ON;");
        runMigrations(this.db);
        return;
      } catch (err) {
        const backupPath = `${this.dbFilePath}.corrupt-${Date.now()}`;
        this.diagnostics.log(
          "error",
          "Database",
          `Database load failed; moving corrupt file to ${backupPath}: ${String(err)}`
        );
        try {
          await fs.promises.rename(this.dbFilePath, backupPath);
        } catch {
          // Ignore rename error.
        }
      }
    }

    this.db = new this.sql.Database();
    this.db.exec("PRAGMA foreign_keys = ON;");
    runMigrations(this.db);
    await this.flush();
  }

  getInstance(): SqlJsDatabase {
    if (!this.db) {
      throw new Error("WorkspaceDatabase is not open.");
    }
    return this.db;
  }

  async flush(): Promise<void> {
    this.flushQueue = this.flushQueue.then(async () => {
      if (!this.db) return;
      const data = this.db.export();
      const tmpPath = `${this.dbFilePath}.tmp`;
      await fs.promises.writeFile(tmpPath, Buffer.from(data));
      await fs.promises.rename(tmpPath, this.dbFilePath);
    });
    return this.flushQueue;
  }

  async exportBackup(destPath: string): Promise<void> {
    await this.flush();
    await fs.promises.copyFile(this.dbFilePath, destPath);
  }

  async clearAll(): Promise<void> {
    if (!this.db) return;
    this.db.exec("DELETE FROM attachments; DELETE FROM events; DELETE FROM messages; DELETE FROM conversations;");
    await this.flush();
  }

  getDbPath(): string {
    return this.dbFilePath;
  }

  close(): void {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }
}
