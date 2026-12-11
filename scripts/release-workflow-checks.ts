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

/**
 * True when a job body runs `bash <script>`. A step's `name:`, a comment, and a command that only
 * prints the text (`echo "bash <script>"`) mention the script without running it.
 */
export const runsScript = (body: string[], script: string): boolean => {
  const invocation = new RegExp(`\\bbash\\s+${script.replace(/[.]/g, "\\.")}(?![\\w.-])`);
  return body.some((line) => {
    const command = commandOf(line);
    return command !== null && !/^(?:echo|printf)\b/.test(command) && invocation.test(command);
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
  // Only the comparison's own block counts: stop at the first `fi`, so a later `exit 1` elsewhere
  // in the job cannot stand in for a deleted one.
  const rest = body.slice(compare + 1);
  const end = rest.findIndex((line) => /^\s*fi\b/.test(line));
  return (end === -1 ? rest : rest.slice(0, end)).some((line) => /^\s*exit 1\b/.test(line));
};
