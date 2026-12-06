import { describe, expect, it } from "vitest";
import {
  buildExecutableCandidates,
  buildSpawnEnv,
  isWindowsBatchFile
} from "../src/acp/ProcessManager";

describe("ProcessManager cross-platform helpers", () => {
  it("builds Windows executable candidates with PATHEXT and standard install folders", () => {
    const candidates = buildExecutableCandidates("agy", {
      platform: "win32",
      configuredPath: "C:\\Custom\\agy.cmd",
      homeDir: "C:\\Users\\alice",
      env: {
        LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local",
        PROGRAMFILES: "C:\\Program Files",
        USERPROFILE: "C:\\Users\\alice",
        PATHEXT: ".EXE;.CMD;.BAT",
        PATH: "C:\\Tools;C:\\Windows\\System32"
      }
    });

    expect(candidates[0]).toBe("C:\\Custom\\agy.cmd");
    expect(candidates).toContain("C:\\Users\\alice\\AppData\\Local\\Programs\\Antigravity\\bin\\agy.exe");
    expect(candidates).toContain("C:\\Users\\alice\\AppData\\Local\\Programs\\Antigravity\\bin\\agy.cmd");
    expect(candidates).toContain("C:\\Program Files\\Antigravity\\bin\\agy.exe");
    expect(candidates).toContain("C:\\Users\\alice\\.local\\bin\\agy.cmd");
    expect(candidates).toContain("C:\\Tools\\agy.exe");
  });

  it("builds macOS executable candidates and augments GUI PATH", () => {
    const candidates = buildExecutableCandidates("agy", {
      platform: "darwin",
      homeDir: "/Users/alice",
      env: {
        PATH: "/usr/bin:/bin"
      }
    });

    expect(candidates[0]).toBe("/opt/homebrew/bin/agy");
    expect(candidates).toContain("/usr/local/bin/agy");
    expect(candidates).toContain("/Users/alice/.local/bin/agy");
    expect(candidates).toContain("/Applications/Antigravity.app/Contents/Resources/app/bin/agy");

    const env = buildSpawnEnv("darwin", { PATH: "/usr/bin:/bin" }, "/Users/alice");
    expect(env["PATH"]).toContain("/opt/homebrew/bin");
    expect(env["PATH"]).toContain("/usr/local/bin");
    expect(env["PATH"]).toContain("/Users/alice/.local/bin");
  });

  it("detects Windows batch wrappers only on win32", () => {
    expect(isWindowsBatchFile("C:\\Tools\\agy.cmd", "win32")).toBe(true);
    expect(isWindowsBatchFile("C:\\Tools\\agy.BAT", "win32")).toBe(true);
    expect(isWindowsBatchFile("C:\\Tools\\agy.exe", "win32")).toBe(false);
    expect(isWindowsBatchFile("/usr/local/bin/agy.cmd", "linux")).toBe(false);
  });
});
