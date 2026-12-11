/** Pure helpers for scripts/check-release-workflow.ts, split out so they can be tested. */

/** The code of one workflow line: no `name:` line, no comment, no leading `run:`. */
const commandOf = (line: string): string | null => {
  if (/^\s*(?:-\s*)?name:/.test(line)) return null;
  const code = line.replace(/\s#.*$/, "");
  if (/^\s*#/.test(code)) return null;
  return code
    .replace(/^\s*(?:-\s*)?run:\s*[|>]?[-+]?\s*/, "")
    .replace(/^\s+/, "")
    .trim();
};

const COMMAND_PREFIX = /^\s*(?:(?:if|then|else|elif|do|while|until|!|exec|time)\s+)*$/;

/** The quote still open at the end of `text` (`"` or `'`), or null. A `'` inside `"` is plain text. */
const openQuote = (text: string): '"' | "'" | null => {
  let open: '"' | "'" | null = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "\\" && open !== "'") i++;
    else if (c === '"' && open !== "'") open = open === '"' ? null : '"';
    else if (c === "'" && open !== '"') open = open === "'" ? null : "'";
  }
  return open;
};

/**
 * True when a job body runs `bash <script>`. A step's `name:`, a comment, and printed text
 * (`echo "bash <script>"`, also after `&&`, `||` or `;`) mention the script without running it.
 * The script counts only at command position: at the start of a command, after a separator
 * (`&&`, `||`, `;`, `|`, `(`, a backtick) or inside `$(...)`.
 */
export const runsScript = (body: string[], script: string): boolean => {
  const invocation = new RegExp(`\\bbash\\s+${script.replace(/[.]/g, "\\.")}(?![\\w.-])`, "g");
  return body.some((line) => {
    const command = commandOf(line);
    if (command === null) return false;
    for (const match of command.matchAll(invocation)) {
      const before = command.slice(0, match.index);
      const separator = /(?:&&|\|\||[;|(`]|\$\()(?!.*(?:&&|\|\||[;|(`]|\$\())/s.exec(before);
      const sinceSeparator = separator
        ? before.slice(separator.index + separator[0].length)
        : before;
      const insideSubstitution = separator?.[0] === "$(";
      const quote = openQuote(before);
      if (
        COMMAND_PREFIX.test(sinceSeparator) &&
        (quote === null || (quote === '"' && insideSubstitution))
      )
        return true;
    }
    return false;
  });
};

/**
 * True when a job body compares the rebuild stamp and fails the job (`exit 1`) inside that same
 * `if` block. Generating the expected stamp alone proves nothing: the comparison and its `exit 1`
 * are what reject a missing rebuild.
 */
export const comparesStamp = (body: string[]): boolean => {
  const compare = body.findIndex((line) => {
    const command = commandOf(line);
    return command !== null && /\[\s+"\$BUILT_FOR"\s+!=\s+"\$EXPECTED"\s+\]/.test(command);
  });
  if (compare === -1) return false;
  const rest = body.slice(compare + 1);
  const end = rest.findIndex((line) => /^\s*fi\b/.test(line));
  return (end === -1 ? rest : rest.slice(0, end)).some((line) => /^\s*exit 1\b/.test(line));
};
