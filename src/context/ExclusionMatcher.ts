import fs from "fs";
import path from "path";

export class ExclusionMatcher {
  private readonly patterns: string[];
  private readonly caseInsensitive: boolean;

  constructor(
    patterns: string[],
    caseInsensitive = process.platform === "win32" || process.platform === "darwin"
  ) {
    this.caseInsensitive = caseInsensitive;
    this.patterns = patterns
      .map((p) => p.trim().replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, ""))
      .filter((p) => p.length > 0 && !p.startsWith("#"))
      .map((p) => (this.caseInsensitive ? p.toLowerCase() : p));
  }

  isExcluded(relativePath: string): boolean {
    const normalized = this.normalize(relativePath);
    if (!normalized) return false;
    if (normalized === ".." || normalized.startsWith("../")) {
      return true;
    }

    const segments = normalized.split("/");
    for (const pattern of this.patterns) {
      if (this.matchesPattern(normalized, segments, pattern)) {
        return true;
      }
    }
    return false;
  }

  isSafePathInsideRoot(vaultRoot: string, candidatePath: string): boolean {
    try {
      const resolvedRoot = fs.realpathSync(vaultRoot);
      const resolvedCandidate = fs.realpathSync(candidatePath);
      const rel = path.relative(resolvedRoot, resolvedCandidate);
      if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) {
        return !this.isExcluded(rel);
      }
      return false;
    } catch {
      return false;
    }
  }

  private normalize(relPath: string): string {
    const clean = relPath.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
    return this.caseInsensitive ? clean.toLowerCase() : clean;
  }

  private matchesPattern(normalized: string, segments: string[], pattern: string): boolean {
    if (!pattern.includes("*") && !pattern.includes("/")) {
      return segments.includes(pattern);
    }

    if (normalized === pattern || normalized.startsWith(`${pattern}/`)) {
      return true;
    }

    const regex = this.globToRegExp(pattern);
    return regex.test(normalized);
  }

  private globToRegExp(glob: string): RegExp {
    const escaped = glob
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*\*/g, "<<<DOUBLESTAR>>>")
      .replace(/\*/g, "[^/]*")
      .replace(/<<<DOUBLESTAR>>>/g, ".*");
    return new RegExp(`^${escaped}(?:/.*)?$`);
  }
}
