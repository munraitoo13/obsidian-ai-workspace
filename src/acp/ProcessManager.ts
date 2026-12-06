import { ChildProcessWithoutNullStreams, execFile, spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { clearTimeout as cancelTimeout, setTimeout as scheduleTimeout } from "node:timers";
import { promisify } from "util";
import { DiagnosticsService } from "../services/DiagnosticsService";

const execFileAsync = promisify(execFile);

export interface ManagedProcess {
  child: ChildProcessWithoutNullStreams;
  executablePath: string;
  stop: () => Promise<void>;
}

export interface ExecutableCandidateOptions {
  platform: NodeJS.Platform;
  configuredPath?: string;
  homeDir: string;
  env: NodeJS.ProcessEnv;
}

export function isWindowsBatchFile(
  executablePath: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  return platform === "win32" && /\.(cmd|bat)$/i.test(executablePath);
}

export function buildSpawnEnv(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  homeDir: string
): NodeJS.ProcessEnv {
  if (platform !== "darwin") {
    return env;
  }

  const extraDirs = [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    path.posix.join(homeDir, ".local", "bin")
  ];
  const currentPath = env["PATH"] ?? "";
  const parts = currentPath.split(":").filter((p) => p.length > 0);
  for (const dir of extraDirs) {
    if (!parts.includes(dir)) {
      parts.push(dir);
    }
  }
  return {
    ...env,
    PATH: parts.join(":")
  };
}

export function buildExecutableCandidates(
  binaryName: string,
  options: ExecutableCandidateOptions
): string[] {
  const { platform, configuredPath, homeDir, env } = options;
  const seen = new Set<string>();
  const candidates: string[] = [];

  const pushUnique = (value: string | undefined) => {
    if (!value) return;
    if (!seen.has(value)) {
      seen.add(value);
      candidates.push(value);
    }
  };

  if (configuredPath && configuredPath.trim().length > 0) {
    pushUnique(configuredPath.trim());
  }

  if (platform === "win32") {
    const rawPathExt = env["PATHEXT"] ?? ".EXE;.CMD;.BAT";
    const exts = rawPathExt
      .split(";")
      .map((ext) => ext.trim())
      .filter((ext) => ext.length > 0);
    const hasExt = /\.[a-z0-9]+$/i.test(binaryName);
    const names = hasExt ? [binaryName] : [...exts.map((ext) => `${binaryName}${ext.toLowerCase()}`), binaryName];

    const dirs: string[] = [];
    const localAppData = env["LOCALAPPDATA"];
    if (localAppData) {
      dirs.push(path.win32.join(localAppData, "Programs", "Antigravity", "bin"));
    }
    const programFiles = env["PROGRAMFILES"] ?? env["ProgramFiles"];
    if (programFiles) {
      dirs.push(path.win32.join(programFiles, "Antigravity", "bin"));
    }
    const userProfile = env["USERPROFILE"] || homeDir;
    if (userProfile) {
      dirs.push(path.win32.join(userProfile, ".local", "bin"));
      dirs.push(path.win32.join(userProfile, ".opencode", "bin"));
    }
    const pathEnv = env["PATH"] ?? env["Path"] ?? "";
    for (const dir of pathEnv.split(";")) {
      const trimmed = dir.trim();
      if (trimmed) {
        dirs.push(trimmed);
      }
    }

    for (const dir of dirs) {
      for (const name of names) {
        pushUnique(path.win32.join(dir, name));
      }
    }
    return candidates;
  }

  if (platform === "darwin") {
    pushUnique(`/opt/homebrew/bin/${binaryName}`);
    pushUnique(`/usr/local/bin/${binaryName}`);
    pushUnique(path.posix.join(homeDir, ".local", "bin", binaryName));
    pushUnique(path.posix.join(homeDir, ".opencode", "bin", binaryName));
    pushUnique(`/Applications/Antigravity.app/Contents/Resources/app/bin/${binaryName}`);
    pushUnique(
      path.posix.join(homeDir, "Applications", "Antigravity.app", "Contents", "Resources", "app", "bin", binaryName)
    );
  } else {
    pushUnique(`/usr/bin/${binaryName}`);
    pushUnique(`/usr/local/bin/${binaryName}`);
    pushUnique(path.posix.join(homeDir, ".local", "bin", binaryName));
    pushUnique(path.posix.join(homeDir, ".opencode", "bin", binaryName));
  }

  const pathEnv = env["PATH"] ?? "";
  for (const dir of pathEnv.split(":")) {
    const trimmed = dir.trim();
    if (trimmed) {
      pushUnique(path.posix.join(trimmed, binaryName));
    }
  }

  return candidates;
}

export class ProcessManager {
  private readonly diagnostics: DiagnosticsService;
  private readonly activeProcesses = new Set<ManagedProcess>();

  constructor(diagnostics: DiagnosticsService) {
    this.diagnostics = diagnostics;
  }

  async resolveExecutable(binaryName: string, configuredPath?: string): Promise<string | null> {
    const candidates = buildExecutableCandidates(binaryName, {
      platform: process.platform,
      configuredPath,
      homeDir: os.homedir(),
      env: process.env
    });
    const accessMode = process.platform === "win32" ? fs.constants.F_OK : fs.constants.X_OK;

    for (const candidate of candidates) {
      try {
        const stat = await fs.promises.stat(candidate);
        if (!stat.isFile()) continue;
        await fs.promises.access(candidate, accessMode);
        return candidate;
      } catch {
        // Try next candidate.
      }
    }

    return null;
  }

  async getVersion(executablePath: string): Promise<string | null> {
    try {
      const env = buildSpawnEnv(process.platform, process.env, os.homedir());
      const { command, commandArgs } = this.buildLaunchCommand(executablePath, ["--version"]);
      const { stdout } = await execFileAsync(command, commandArgs, {
        timeout: 5000,
        windowsHide: true,
        env
      });
      return stdout.trim() || null;
    } catch (err) {
      this.diagnostics.log("warn", "ProcessManager", `Version check failed: ${String(err)}`);
      return null;
    }
  }

  spawnAcp(executablePath: string, args: string[], cwd: string): ManagedProcess {
    if (args.includes("--dangerously-skip-permissions")) {
      throw new Error("Refusing to auto-launch with --dangerously-skip-permissions.");
    }

    this.diagnostics.log("info", "ProcessManager", `Spawning ${executablePath} ${args.join(" ")} in ${cwd}`);

    const env = buildSpawnEnv(process.platform, process.env, os.homedir());
    const { command, commandArgs } = this.buildLaunchCommand(executablePath, args);
    const child = spawn(command, commandArgs, {
      cwd,
      env,
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"]
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      for (const line of chunk.split("\n")) {
        const trimmed = line.trim();
        if (trimmed) {
          this.diagnostics.log("warn", "agy-stderr", trimmed);
        }
      }
    });

    const managed: ManagedProcess = {
      child,
      executablePath,
      stop: async () => {
        if (child.killed || child.exitCode !== null) {
          this.activeProcesses.delete(managed);
          return;
        }
        await new Promise<void>((resolve) => {
          const finish = () => {
            this.activeProcesses.delete(managed);
            resolve();
          };

          const forceTimer = scheduleTimeout(() => {
            if (child.exitCode === null) {
              if (process.platform === "win32" && child.pid) {
                execFile(
                  "taskkill",
                  ["/pid", String(child.pid), "/T", "/F"],
                  { windowsHide: true },
                  () => finish()
                );
                return;
              }
              try {
                child.kill("SIGKILL");
              } catch {
                // Process already exited.
              }
            }
            finish();
          }, 2500);

          child.once("exit", () => {
            cancelTimeout(forceTimer);
            finish();
          });

          try {
            child.stdin.end();
            if (process.platform === "win32") {
              child.kill();
            } else {
              child.kill("SIGTERM");
            }
          } catch {
            cancelTimeout(forceTimer);
            finish();
          }
        });
      }
    };

    child.once("exit", (code, signal) => {
      this.activeProcesses.delete(managed);
      this.diagnostics.log("info", "ProcessManager", `Process exited (code=${code}, signal=${signal})`);
    });

    this.activeProcesses.add(managed);
    return managed;
  }

  private buildLaunchCommand(
    executablePath: string,
    args: string[]
  ): { command: string; commandArgs: string[] } {
    if (isWindowsBatchFile(executablePath)) {
      const comSpec = process.env["ComSpec"] || "cmd.exe";
      return {
        command: comSpec,
        commandArgs: ["/d", "/s", "/c", executablePath, ...args]
      };
    }
    return {
      command: executablePath,
      commandArgs: args
    };
  }

  async stopAll(): Promise<void> {
    const list = Array.from(this.activeProcesses);
    await Promise.all(list.map((p) => p.stop()));
  }

  getActiveCount(): number {
    return this.activeProcesses.size;
  }
}
