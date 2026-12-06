import fs from "fs";
import path from "path";
import { ExclusionMatcher } from "./ExclusionMatcher";

export interface InstructionSource {
  level: "profile" | "vault_root" | "directory";
  label: string;
  path?: string;
  content: string;
  autoLoadedByRuntime: boolean;
}

export interface ResolvedInstructions {
  sources: InstructionSource[];
  systemPromptAppend: string | undefined;
}

export class InstructionResolver {
  async resolve(options: {
    vaultRoot: string;
    workingDirectory: string;
    instructionFilenames: string[];
    profileInstructions: string;
    exclusionMatcher: ExclusionMatcher;
  }): Promise<ResolvedInstructions> {
    const sources: InstructionSource[] = [];
    const { vaultRoot, workingDirectory, instructionFilenames, profileInstructions, exclusionMatcher } = options;

    if (profileInstructions.trim().length > 0) {
      sources.push({
        level: "profile",
        label: "Agent profile instructions",
        content: profileInstructions.trim(),
        autoLoadedByRuntime: false
      });
    }

    const resolvedVault = path.resolve(vaultRoot);
    const resolvedCwd = path.resolve(workingDirectory || vaultRoot);
    const cwdInsideVault =
      resolvedCwd === resolvedVault || resolvedCwd.startsWith(`${resolvedVault}${path.sep}`);

    const dirChain = this.buildDirectoryChain(resolvedVault, cwdInsideVault ? resolvedCwd : resolvedVault);

    for (let i = 0; i < dirChain.length; i++) {
      const dir = dirChain[i]!;
      const relDir = path.relative(resolvedVault, dir).split(path.sep).join("/");
      if (relDir && exclusionMatcher.isExcluded(relDir)) {
        continue;
      }

      for (const filename of instructionFilenames) {
        const candidate = path.join(dir, filename);
        try {
          const stat = await fs.promises.stat(candidate);
          if (!stat.isFile()) continue;
          const content = (await fs.promises.readFile(candidate, "utf8")).trim();
          if (!content) continue;

          // Antigravity CLI loads AGENTS.md along cwd -> root automatically when cwd is inside the hierarchy.
          const autoLoaded = cwdInsideVault;
          sources.push({
            level: i === 0 ? "vault_root" : "directory",
            label: relDir ? `${relDir}/${filename}` : filename,
            path: candidate,
            content,
            autoLoadedByRuntime: autoLoaded
          });
        } catch {
          // File does not exist in this directory.
        }
      }
    }

    const appendParts = sources
      .filter((s) => !s.autoLoadedByRuntime)
      .map((s) => `## ${s.label}\n${s.content}`);

    return {
      sources,
      systemPromptAppend: appendParts.length > 0 ? appendParts.join("\n\n") : undefined
    };
  }

  private buildDirectoryChain(rootDir: string, targetDir: string): string[] {
    const chain: string[] = [rootDir];
    const rel = path.relative(rootDir, targetDir);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
      return chain;
    }
    let current = rootDir;
    for (const part of rel.split(path.sep)) {
      if (!part) continue;
      current = path.join(current, part);
      chain.push(current);
    }
    return chain;
  }
}
