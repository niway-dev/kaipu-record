/** Questions. Without a terminal a missing answer is an error, never a wait. */
import { createInterface } from "node:readline";
import { Writable } from "node:stream";

export interface Terminal {
  interactive: boolean;
  ask(prompt: string): Promise<string>;
  /** Like `ask`, without showing what is typed or pasted. */
  askHidden(prompt: string): Promise<string>;
}

function readLine(prompt: string, hidden: boolean): Promise<string> {
  process.stdout.write(prompt);
  // Readline echoes through `output`, so a sink hides the answer.
  const sink = new Writable({ write: (_chunk, _encoding, done) => done() });
  const reader = createInterface({
    input: process.stdin,
    output: hidden ? sink : process.stdout,
    terminal: true,
  });
  return new Promise((resolve) => {
    reader.on("SIGINT", () => {
      process.stdout.write("\n");
      process.exit(130);
    });
    reader.question("", (answer) => {
      reader.close();
      if (hidden) process.stdout.write("\n");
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
  constructor(question: string) {
    super(
      `"${question}" needs an answer and there is no terminal to ask in. Run this in a terminal, or pass --yes if the current or default answer is right.`,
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
    if (!this.terminal.interactive) throw new MissingAnswerError(question);
    const suffix = fallback ? ` [${fallback}]` : "";
    for (;;) {
      const answer = (await this.terminal.ask(`${question}${suffix}: `)).trim() || fallback || "";
      const wrong = problem?.(answer) ?? (answer === "" ? "An answer is needed." : null);
      if (!wrong) return answer;
      this.log(wrong);
    }
  }

  async confirm(question: string, fallback: boolean): Promise<boolean> {
    if (this.yes) return fallback;
    if (!this.terminal.interactive) throw new MissingAnswerError(question);
    const answer = (await this.terminal.ask(`${question} ${fallback ? "[Y/n]" : "[y/N]"} `))
      .trim()
      .toLowerCase();
    if (answer === "") return fallback;
    return answer === "y" || answer === "yes";
  }

  /** A hidden answer. With `hasCurrent`, null means "keep the one the server has". */
  async secret(question: string, hasCurrent: boolean): Promise<string | null> {
    if (hasCurrent && this.yes) return null;
    if (!this.terminal.interactive) throw new MissingAnswerError(question);
    const suffix = hasCurrent ? " [set, Enter keeps it]" : "";
    for (;;) {
      const answer = (await this.terminal.askHidden(`${question}${suffix}: `)).trim();
      if (answer !== "") return answer;
      if (hasCurrent) return null;
      this.log("An answer is needed.");
    }
  }
}
