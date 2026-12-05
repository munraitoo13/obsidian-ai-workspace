import fs from "fs";
import path from "path";
import { pathToFileURL } from "url";
import { Notice } from "obsidian";
import { AcpContentBlock } from "../types/acp";
import { AttachmentRecord } from "../types/domain";

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_TEXT_BYTES = 512 * 1024;

const TEXT_EXTENSIONS = new Set([
  ".md", ".txt", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs",
  ".json", ".yaml", ".yml", ".toml", ".css", ".html", ".xml",
  ".py", ".go", ".rs", ".sh", ".sql", ".csv", ".ini", ".conf"
]);

const IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif"
]);

export class AttachmentService {
  private readonly tmpDir: string;

  constructor(tmpDir: string) {
    this.tmpDir = tmpDir;
  }

  async handleSelectedFiles(files: FileList): Promise<AttachmentRecord[]> {
    const records: AttachmentRecord[] = [];
    for (const file of Array.from(files)) {
      const rec = await this.processBrowserFile(file, false);
      if (rec) records.push(rec);
    }
    return records;
  }

  async handlePastedImage(file: File): Promise<AttachmentRecord | null> {
    return this.processBrowserFile(file, true);
  }

  createVaultNoteAttachment(vaultPath: string, fullPath: string, size: number): AttachmentRecord {
    return {
      id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: path.basename(vaultPath),
      mimeType: "text/markdown",
      size,
      vaultPath,
      localPath: fullPath,
      kind: "vault_note"
    };
  }

  async buildPromptBlocks(text: string, attachments: AttachmentRecord[]): Promise<AcpContentBlock[]> {
    const blocks: AcpContentBlock[] = [];
    if (text.trim().length > 0) {
      blocks.push({ type: "text", text });
    }

    for (const att of attachments) {
      if (att.kind === "image" && att.localPath) {
        const buf = await fs.promises.readFile(att.localPath);
        blocks.push({
          type: "image",
          data: buf.toString("base64"),
          mimeType: att.mimeType
        });
      } else if ((att.kind === "text" || att.kind === "vault_note") && att.localPath) {
        const content = await fs.promises.readFile(att.localPath, "utf8");
        blocks.push({
          type: "resource",
          resource: {
            uri: pathToFileURL(att.localPath).toString(),
            mimeType: att.mimeType,
            text: content
          }
        });
      }
    }

    if (blocks.length === 0) {
      blocks.push({ type: "text", text: " " });
    }
    return blocks;
  }

  async cleanupOldTempFiles(retentionDays: number): Promise<void> {
    if (!fs.existsSync(this.tmpDir)) return;
    const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
    const entries = await fs.promises.readdir(this.tmpDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const fullPath = path.join(this.tmpDir, entry.name);
      try {
        const stat = await fs.promises.stat(fullPath);
        if (stat.mtimeMs < cutoff) {
          await fs.promises.unlink(fullPath);
        }
      } catch {
        // Ignore cleanup errors.
      }
    }
  }

  private async processBrowserFile(file: File, isClipboard: boolean): Promise<AttachmentRecord | null> {
    const ext = path.extname(file.name).toLowerCase();
    const isImage = IMAGE_MIME_TYPES.has(file.type) || [".png", ".jpg", ".jpeg", ".webp", ".gif"].includes(ext);
    const isText = file.type.startsWith("text/") || TEXT_EXTENSIONS.has(ext);

    if (!isImage && !isText) {
      new Notice(`Unsupported attachment format: ${file.name}. Only images and text/code files are supported.`);
      return null;
    }

    const maxBytes = isImage ? MAX_IMAGE_BYTES : MAX_TEXT_BYTES;
    if (file.size > maxBytes) {
      new Notice(`Attachment "${file.name}" exceeds the ${Math.round(maxBytes / 1024)} KB limit.`);
      return null;
    }

    await fs.promises.mkdir(this.tmpDir, { recursive: true });
    const safeName = `${Date.now()}-${(file.name || "pasted.png").replace(/[^a-zA-Z0-9._-]/g, "_")}`;
    const destPath = path.join(this.tmpDir, safeName);
    const buffer = Buffer.from(await file.arrayBuffer());
    await fs.promises.writeFile(destPath, buffer);

    const mimeType = file.type || (isImage ? "image/png" : "text/plain");
    const previewDataUrl = isImage
      ? `data:${mimeType};base64,${buffer.toString("base64")}`
      : undefined;

    return {
      id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: isClipboard ? `clipboard-${safeName}` : file.name,
      mimeType,
      size: file.size,
      localPath: destPath,
      kind: isImage ? "image" : "text",
      previewDataUrl
    };
  }
}
