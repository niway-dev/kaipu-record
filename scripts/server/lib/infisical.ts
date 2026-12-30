/** Reads Infisical. Nothing here writes to it: a person changes a value there. */
import type { Context } from "./context";
import type { Values } from "./variables";

/** The same folders as `scripts/env-pull.sh`; docs `deployment/secrets-layout.md` says what each holds. */
export const FOLDERS = ["/public", "/auth", "/deploy", "/signing"];
/** The CLI's answer for a folder that an environment does not have. */
const FOLDER_MISSING = /404[\s\S]*folder with path/i;
const ATTEMPTS = 5;

interface Secret {
  key: string;
  value: string;
  secretValueHidden?: boolean;
}

async function readFolder(
  context: Context,
  environment: string,
  tag: string,
  path: string,
): Promise<Secret[]> {
  const command = [
    "infisical",
    "export",
    `--env=${environment}`,
    `--path=${path}`,
    `--tags=${tag}`,
    // See `export_folder` in scripts/env-pull.sh: expansion has failed on its own.
    "--expand=false",
    "--format=json",
    "--silent",
  ];
  // Infisical drops requests now and then.
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const result = await context.run(command, { cwd: context.root });
    if (result.code === 0) {
      try {
        return (JSON.parse(result.stdout) ?? []) as Secret[];
      } catch {
        // Cut short: the same as a dropped request.
      }
    } else if (FOLDER_MISSING.test(result.stderr)) {
      return [];
    }
    if (attempt < ATTEMPTS) await Bun.sleep(context.retryDelayMs * 2 ** (attempt - 1));
  }
  // The output is left out: it can hold values.
  throw new Error(
    `Infisical did not answer for ${path} (${environment}, tag ${tag}). Check "infisical login" and run again. Nothing was changed.`,
  );
}

/** Every value with the tag in one environment. All folders answer, or it throws. */
export async function readInfisical(
  context: Context,
  environment: "dev" | "prod",
  tag: string,
): Promise<Values> {
  const folders = await Promise.all(
    FOLDERS.map((path) => readFolder(context, environment, tag, path)),
  );
  const values: Values = {};
  for (const secret of folders.flat()) {
    if (secret.secretValueHidden) {
      throw new Error(`Your Infisical account cannot read the value of ${secret.key}.`);
    }
    if (values[secret.key] !== undefined && values[secret.key] !== secret.value) {
      throw new Error(`${secret.key} is in two Infisical folders with different values.`);
    }
    values[secret.key] = secret.value;
  }
  if (Object.keys(values).length === 0) {
    throw new Error(`No variable has the tag ${tag} in Infisical's ${environment} environment.`);
  }
  return values;
}
