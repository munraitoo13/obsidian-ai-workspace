import { DiagnosticsEntry } from "../types/domain";

const SECRET_PATTERNS: RegExp[] = [
  /(Bearer\s+)[A-Za-z0-9._-]+/gi,
  /(ya29\.[A-Za-z0-9._-]+)/g,
  /(AIza[A-Za-z0-9_-]{20,})/g,
  /(sk-[A-Za-z0-9_-]{16,})/g,
  /("?(?:token|api_key|apiKey|secret|password|authorization)"?\s*[:=]\s*"?)[^"\s,}]+/gi
];

export function sanitizeLogMessage(input: string): string {
  let out = input;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (full, prefix) => (prefix ? `${prefix}[REDACTED]` : "[REDACTED]"));
  }
  return out;
}

export class DiagnosticsService {
  private readonly entries: DiagnosticsEntry[] = [];
  private readonly maxEntries: number;

  constructor(maxEntries = 200) {
    this.maxEntries = maxEntries;
  }

  log(level: DiagnosticsEntry["level"], source: string, message: string): void {
    const entry: DiagnosticsEntry = {
      timestamp: Date.now(),
      level,
      source,
      message: sanitizeLogMessage(message)
    };
    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries.shift();
    }
  }

  getEntries(): DiagnosticsEntry[] {
    return [...this.entries];
  }

  formatSummary(): string {
    if (this.entries.length === 0) {
      return "No diagnostic entries recorded.";
    }
    return this.entries
      .map((e) => {
        const ts = new Date(e.timestamp).toISOString();
        return `[${ts}] [${e.level.toUpperCase()}] [${e.source}] ${e.message}`;
      })
      .join("\n");
  }

  clear(): void {
    this.entries.length = 0;
  }
}
