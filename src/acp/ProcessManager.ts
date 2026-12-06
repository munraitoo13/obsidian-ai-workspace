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

export class ProcessManager {
  private readonly diagnostics: DiagnosticsService;
  private readonly activeProcesses = new Set<ManagedProcess>();

  constructor(diagnostics: DiagnosticsService) {
    this.diagnostics = diagnostics;
  }

  async resolveExecutable(binaryName: string, configuredPath?: string): Promise<string | null> {
    const candidates: string[] = [];
    if (configuredPath && configuredPath.trim().length > 0) {
      candidates.push(configuredPath.trim());
    }

    const home = os.homedir();
    candidates.push(
      `/usr/bin/${binaryName}`,
      `/usr/local/bin/${binaryName}`,
      path.join(home, ".local", "bin", binaryName)
    );

    const pathEnv = process.env["PATH"] ?? "";
    for (const dir of pathEnv.split(path.delimiter)) {
      if (dir) {
        candidates.push(path.join(dir, binaryName));
      }
    }

    for (const candidate of candidates) {
      try {
        await fs.promises.access(candidate, fs.constants.X_OK);
        return candidate;
      } catch {
        // Try next candidate.
      }
    }

    return null;
  }

  async getVersion(executablePath: string): Promise<string | null> {
    try {
      const { stdout } = await execFileAsync(executablePath, ["--version"], { timeout: 5000 });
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

    const child = spawn(executablePath, args, {
      cwd,
      shell: false,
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
          const forceTimer = scheduleTimeout(() => {
            if (child.exitCode === null) {
              try {
                child.kill("SIGKILL");
              } catch {
                // Process already exited.
              }
            }
            this.activeProcesses.delete(managed);
            resolve();
          }, 2500);

          child.once("exit", () => {
            cancelTimeout(forceTimer);
            this.activeProcesses.delete(managed);
            resolve();
          });

          try {
            child.stdin.end();
            child.kill("SIGTERM");
          } catch {
            cancelTimeout(forceTimer);
            this.activeProcesses.delete(managed);
            resolve();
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

  async stopAll(): Promise<void> {
    const list = Array.from(this.activeProcesses);
    await Promise.all(list.map((p) => p.stop()));
  }

  getActiveCount(): number {
    return this.activeProcesses.size;
  }
}
