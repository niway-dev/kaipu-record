/**
 * Keeps secret values off the screen. Every value the CLI reads, generates or is given is added
 * here, and every line it prints goes through `text`, including the output of a failed command.
 */
export class Redactor {
  private readonly values = new Set<string>();

  add(value: string): void {
    // Anything shorter is no secret, and replacing it would mangle ordinary text.
    if (value.length >= 6) this.values.add(value);
  }

  text(input: string): string {
    // Longest first, so a secret that contains another one is replaced whole.
    const ordered = [...this.values].sort((a, b) => b.length - a.length);
    return ordered.reduce((out, value) => out.split(value).join("[redacted]"), input);
  }
}
