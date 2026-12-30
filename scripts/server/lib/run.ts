/** Runs the other command line tools. The one seam the tests replace with fakes. */
export interface RunOptions {
  cwd: string;
  /** Written to the command's standard input. Secrets travel here, never in `command`. */
  input?: string;
  /** The command talks to the person itself (a login, a project picker). Nothing is captured. */
  interactive?: boolean;
  /** Started and not waited for, with no streams: a program that opens a window. */
  background?: boolean;
  env?: Record<string, string>;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** No time limit, on purpose: a build or a deploy takes as long as it takes, and a login waits. */
export type Runner = (command: string[], options: RunOptions) => Promise<RunResult>;

export const spawnRunner: Runner = async (command, options) => {
  const env = { ...process.env, ...options.env };
  try {
    if (options.background) {
      Bun.spawn(command, {
        cwd: options.cwd,
        env,
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      }).unref();
      return { code: 0, stdout: "", stderr: "" };
    }
    if (options.interactive) {
      const child = Bun.spawn(command, {
        cwd: options.cwd,
        env,
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
      });
      return { code: await child.exited, stdout: "", stderr: "" };
    }
    const child = Bun.spawn(command, {
      cwd: options.cwd,
      env,
      stdin: options.input === undefined ? "ignore" : new TextEncoder().encode(options.input),
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { code, stdout, stderr };
  } catch (error) {
    // The program is not there to run.
    return { code: 127, stdout: "", stderr: error instanceof Error ? error.message : "" };
  }
};
