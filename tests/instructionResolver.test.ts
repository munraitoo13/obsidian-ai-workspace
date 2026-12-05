import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it } from "vitest";
import { ExclusionMatcher } from "../src/context/ExclusionMatcher";
import { InstructionResolver } from "../src/context/InstructionResolver";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});

describe("InstructionResolver", () => {
  it("resolves profile, vault root, and parent-to-child instructions without duplicating runtime-loaded files", async () => {
    const vault = await fs.promises.mkdtemp(path.join(os.tmpdir(), "oaiw-inst-"));
    tempDirs.push(vault);

    const projectDir = path.join(vault, "01. Projects", "Demo");
    await fs.promises.mkdir(projectDir, { recursive: true });
    await fs.promises.writeFile(path.join(vault, "AGENTS.md"), "Root rule");
    await fs.promises.writeFile(path.join(vault, "01. Projects", "AGENTS.md"), "Projects rule");
    await fs.promises.writeFile(path.join(projectDir, "AGENTS.md"), "Demo rule");

    const resolver = new InstructionResolver();
    const res = await resolver.resolve({
      vaultRoot: vault,
      workingDirectory: projectDir,
      instructionFilenames: ["AGENTS.md"],
      profileInstructions: "Profile rule",
      exclusionMatcher: new ExclusionMatcher([])
    });

    expect(res.sources.map((s) => s.label)).toEqual([
      "Agent profile instructions",
      "AGENTS.md",
      "01. Projects/AGENTS.md",
      "01. Projects/Demo/AGENTS.md"
    ]);
    // Profile instructions are appended; AGENTS.md inside cwd hierarchy are marked autoLoadedByRuntime
    expect(res.systemPromptAppend).toContain("Profile rule");
    expect(res.systemPromptAppend).not.toContain("Root rule");
  });
});
