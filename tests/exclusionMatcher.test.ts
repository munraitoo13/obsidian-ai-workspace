import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it } from "vitest";
import { ExclusionMatcher } from "../src/context/ExclusionMatcher";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});

describe("ExclusionMatcher", () => {
  it("excludes folder names, globs, and parent traversal", () => {
    const matcher = new ExclusionMatcher([".git", "node_modules", "02. Areas/Personal", "*.secret"]);
    expect(matcher.isExcluded(".git/config")).toBe(true);
    expect(matcher.isExcluded("sub/node_modules/pkg/index.js")).toBe(true);
    expect(matcher.isExcluded("02. Areas/Personal/notes.md")).toBe(true);
    expect(matcher.isExcluded("keys.secret")).toBe(true);
    expect(matcher.isExcluded("../outside.md")).toBe(true);
    expect(matcher.isExcluded("01. Projects/Plan.md")).toBe(false);
  });

  it("matches exclusions case-insensitively when enabled", () => {
    const matcher = new ExclusionMatcher(["02. Areas/Personal", "*.SECRET"], true);
    expect(matcher.isExcluded("02. areas/personal/notes.md")).toBe(true);
    expect(matcher.isExcluded("Keys.secret")).toBe(true);
    expect(matcher.isExcluded("01. Projects/Plan.md")).toBe(false);
  });

  it("blocks paths and symlinks pointing outside the vault root", async () => {
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "oaiw-vault-"));
    const outside = await fs.promises.mkdtemp(path.join(os.tmpdir(), "oaiw-out-"));
    tempDirs.push(root, outside);

    const insideFile = path.join(root, "inside.md");
    const outsideFile = path.join(outside, "secret.md");
    const linkPath = path.join(root, "escape-link.md");

    await fs.promises.writeFile(insideFile, "ok");
    await fs.promises.writeFile(outsideFile, "secret");

    const matcher = new ExclusionMatcher([]);
    expect(matcher.isSafePathInsideRoot(root, insideFile)).toBe(true);
    expect(matcher.isSafePathInsideRoot(root, outsideFile)).toBe(false);

    try {
      await fs.promises.symlink(outsideFile, linkPath);
      expect(matcher.isSafePathInsideRoot(root, linkPath)).toBe(false);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EPERM") {
        throw err;
      }
    }
  });
});
