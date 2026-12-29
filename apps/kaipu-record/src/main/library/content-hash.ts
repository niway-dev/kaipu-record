import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";

function abortError(): Error {
  const error = new Error("hashing aborted");
  error.name = "AbortError";
  return error;
}

/**
 * base64 sha256 of a file, streamed (a recording can be a gigabyte). base64 is the
 * encoding R2 stores in `x-amz-checksum-sha256`, so local and cloud compare as
 * plain strings. An optional AbortSignal stops a long read (Sweep duplicate hints).
 */
export function sha256FileBase64(path: string, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path);
    const onAbort = (): void => {
      stream.destroy(abortError());
    };
    const cleanup = (): void => signal?.removeEventListener("abort", onAbort);
    signal?.addEventListener("abort", onAbort, { once: true });
    stream
      .on("data", (chunk) => hash.update(chunk))
      .on("error", (error) => {
        cleanup();
        reject(signal?.aborted ? abortError() : error);
      })
      .on("end", () => {
        cleanup();
        if (signal?.aborted) reject(abortError());
        else resolve(hash.digest("base64"));
      });
  });
}
