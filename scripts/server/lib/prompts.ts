/** Questions. Without a terminal a missing answer is an error, never a wait. */
import { createInterface } from "node:readline";
import { Writable } from "node:stream";

export interface Terminal {
  interactive: boolean;
  ask(prompt: string): Promise<string>;
  /** Like `ask`, without showing what is typed or pasted. */
  askHidden(prompt: string): Promise<string>;
}

export class InputClosedError extends Error {
  constructor() {
    super("Input was closed before the question was answered. Run the command again to continue.");
    this.name = "InputClosedError";
  }
}

export function readLine(
  prompt: string,
  hidden: boolean,
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
): Promise<string> {
  // Readline redraws the line on Backspace and the arrows, so it has to know a visible prompt.
  if (hidden) output.write(prompt);
  // Readline echoes through `output`, so a sink hides the answer.
  const sink = new Writable({ write: (_chunk, _encoding, done) => done() });
  const reader = createInterface({ input, output: hidden ? sink : output, terminal: true });
  return new Promise((resolve, reject) => {
    let answered = false;
    reader.on("SIGINT", () => {
      output.write("\n");
      process.exit(130);
    });
    // Ctrl-D or the end of the input. Unhandled, the command would end with nothing left to wait
    // for, and exit 0.
    reader.on("close", () => {
      if (answered) return;
      output.write("\n");
      reject(new InputClosedError());
    });
    reader.question(hidden ? "" : prompt, (answer) => {
      answered = true;
      reader.close();
      if (hidden) output.write("\n");
      resolve(answer);
    });
  });
}

export const processTerminal: Terminal = {
  interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
  ask: (prompt) => readLine(prompt, false),
  askHidden: (prompt) => readLine(prompt, true),
};

export class MissingAnswerError extends Error {
  /** `canAccept`: there is a current or default answer that --yes would take. */
  constructor(question: string, canAccept: boolean) {
    const yes = canAccept ? ", or pass --yes if the current or default answer is right" : "";
    super(
      `"${question}" needs an answer and there is no terminal to ask in. Run this in a terminal${yes}.`,
    );
    this.name = "MissingAnswerError";
  }
}

export interface TextQuestion {
  /** The current or default answer, kept when the person presses Enter or passes `--yes`. */
  fallback?: string;
  /** Returns what is wrong with an answer, or null. */
  problem?: (answer: string) => string | null;
}

export class Prompter {
  constructor(
    private readonly terminal: Terminal,
    private readonly yes: boolean,
    private readonly log: (line: string) => void,
  ) {}

  get interactive(): boolean {
    return this.terminal.interactive;
  }

  async text(question: string, { fallback, problem }: TextQuestion = {}): Promise<string> {
    const usable = fallback !== undefined && !problem?.(fallback);
    if (this.yes && usable) return fallback;
    if (!this.terminal.interactive) throw new MissingAnswerError(question, usable);
    const suffix = fallback ? ` [${fallback}]` : "";
    for (;;) {
      const answer = (await this.terminal.ask(`${question}${suffix}: `)).trim() || fallback || "";
      // A custom rule decides whether empty is allowed; without one, an answer is needed.
      const wrong = problem ? problem(answer) : answer === "" ? "An answer is needed." : null;
      if (!wrong) return answer;
      this.log(wrong);
    }
  }

  async confirm(question: string, fallback: boolean): Promise<boolean> {
    if (this.yes) return fallback;
    if (!this.terminal.interactive) throw new MissingAnswerError(question, true);
    const answer = (await this.terminal.ask(`${question} ${fallback ? "[Y/n]" : "[y/N]"} `))
      .trim()
      .toLowerCase();
    if (answer === "") return fallback;
    return answer === "y" || answer === "yes";
  }

  /** A hidden answer. With `hasCurrent`, null means "keep the one the server has". */
  async secret(question: string, hasCurrent: boolean): Promise<string | null> {
    if (hasCurrent && this.yes) return null;
    if (!this.terminal.interactive) throw new MissingAnswerError(question, hasCurrent);
    const suffix = hasCurrent ? " [set, Enter keeps it]" : "";
    for (;;) {
      const answer = (await this.terminal.askHidden(`${question}${suffix}: `)).trim();
      if (answer !== "") return answer;
      if (hasCurrent) return null;
      this.log("An answer is needed.");
    }
  }
}
