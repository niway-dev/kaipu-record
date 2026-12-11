import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import { killAllTextRecognitionHelpers, runHelperProcess } from "./helper-process";

const run = (script: string, timeoutMs = 10_000) =>
  runHelperProcess({
    command: process.execPath,
    args: ["-e", script],
    input: undefined,
    timeoutMs,
    spawnImpl: spawn,
    keepStderr: true,
  });

// Windows has no signals: a killed process reports exit code 1, so the signal tests skip there.
const posixOnly = it.skipIf(process.platform === "win32");

describe("runHelperProcess", () => {
  posixOnly("reports the signal that ended the helper, not a null exit code", async () => {
    const result = await run(`process.kill(process.pid, "SIGKILL")`);
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("helper killed by signal SIGKILL");
  });

  it("keeps stderr next to the exit code", async () => {
    const result = await run(`process.stderr.write("bad image"); process.exit(2)`);
    expect(result.reason).toBe("exit code 2: bad image");
  });

  posixOnly("killAllTextRecognitionHelpers ends every running helper", async () => {
    const pending = [run(`setInterval(() => {}, 1000)`), run(`setInterval(() => {}, 1000)`)];
    await new Promise((resolve) => setTimeout(resolve, 300));
    killAllTextRecognitionHelpers();
    const results = await Promise.all(pending);
    for (const result of results) {
      expect(result.ok).toBe(false);
      expect(result.reason).toContain("SIGKILL");
    }
  });
});
