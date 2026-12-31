import { describe, expect, it, spyOn } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { PassThrough } from "node:stream";

import { createR2Storage } from "../../../packages/infra-storage/src/r2-storage";
import { parseFlags } from "./context";
import { ConvexCli } from "./convex";
import { FakeWorld } from "./fakes";
import { InputClosedError, Prompter, readLine } from "./prompts";
import { corsAllows, parseAccounts, probeBucket, r2Endpoint, UPLOAD_HEADERS } from "./r2";
import { Redactor } from "./redact";
import { type Runner, spawnRunner } from "./run";
import { linkedProject, redirectProblem } from "./state";

describe("parseAccounts", () => {
  it("reads the table wrangler whoami prints", () => {
    const table = [
      "┌──────────────┬──────────────────────────────────┐",
      "│ Account Name │ Account ID                       │",
      "├──────────────┼──────────────────────────────────┤",
      "│ (redacted)   │ 0123456789abcdef0123456789abcdef │",
      "├──────────────┼──────────────────────────────────┤",
      "│ Second one   │ fedcba9876543210fedcba9876543210 │",
      "└──────────────┴──────────────────────────────────┘",
    ].join("\n");

    expect(parseAccounts(table)).toEqual([
      { name: "(redacted)", id: "0123456789abcdef0123456789abcdef" },
      { name: "Second one", id: "fedcba9876543210fedcba9876543210" },
    ]);
  });
});

describe("corsAllows", () => {
  const rules = [
    "allowed_origins:  https://a.example.com, https://b.example.com",
    "allowed_methods:  GET, HEAD, PUT",
    `allowed_headers:  ${UPLOAD_HEADERS.join(", ")}`,
  ].join("\n");

  it("needs the exact origin and the three methods", () => {
    expect(corsAllows(rules, "https://b.example.com")).toBe(true);
    expect(corsAllows(rules, "https://example.com")).toBe(false);
    expect(corsAllows(rules.replace(", PUT", ""), "https://a.example.com")).toBe(false);
    expect(corsAllows("", "https://a.example.com")).toBe(false);
  });

  it("needs every header an upload sends", () => {
    const origin = "https://a.example.com";
    const withHeaders = (value: string) => rules.replace(/allowed_headers:.*/, value);

    expect(corsAllows(withHeaders("allowed_headers:  *"), origin)).toBe(true);
    expect(corsAllows(withHeaders("allowed_headers:  (no headers)"), origin)).toBe(false);
    expect(corsAllows(withHeaders("allowed_headers:  content-type"), origin)).toBe(false);
    expect(corsAllows(withHeaders(""), origin)).toBe(false);
  });

  it("covers what the storage adapter's upload ticket makes a browser send", async () => {
    const storage = createR2Storage({
      endpoint: r2Endpoint("abc"),
      bucket: "bucket",
      accessKeyId: "access",
      secretAccessKey: "secret",
    });
    const ticket = await storage.createUploadTicket("key", {
      contentType: "video/mp4",
      contentLength: 1,
      checksumSha256: "digest",
      expiresInSeconds: 60,
    });

    // A browser sets the length itself, and CORS does not ask about it.
    const sent = Object.keys(ticket.headers).filter((name) => name !== "content-length");
    expect(sent.sort()).toEqual([...UPLOAD_HEADERS].sort());
  });
});

describe("probeBucket", () => {
  const bucket = {
    endpoint: r2Endpoint("abc"),
    bucket: "bucket",
    accessKeyId: "access",
    secretAccessKey: "secret",
  };

  it.each(["PUT", "HEAD", "DELETE"])("gives up on a %s that is never answered", async (silent) => {
    const asked: string[] = [];
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const { method } = new Request(input, init);
      asked.push(method);
      if (method === silent) return new Promise<Response>(() => {});
      return new Response(null, {
        status: method === "DELETE" ? 204 : 200,
        headers: method === "HEAD" ? { "content-length": "11" } : {},
      });
    }) as typeof fetch);
    try {
      expect(await probeBucket(bucket, new Redactor(), 20)).toBe(
        "R2 did not answer within 0.02 seconds.",
      );
      // An object that was uploaded is still deleted when reading it back is what hangs.
      if (silent === "HEAD") expect(asked).toEqual(["PUT", "HEAD", "DELETE"]);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe("r2Endpoint", () => {
  it("puts the jurisdiction in the host", () => {
    expect(r2Endpoint("abc")).toBe("https://abc.r2.cloudflarestorage.com");
    expect(r2Endpoint("abc", "eu")).toBe("https://abc.eu.r2.cloudflarestorage.com");
  });
});

describe("parseFlags", () => {
  it("rejects a flag the command does not have", () => {
    expect(() => parseFlags(["--force"])).toThrow();
    expect(parseFlags(["--force"], ["force"]).force).toBe(true);
    expect(parseFlags(["--jurisdiction", "eu"], ["jurisdiction"]).jurisdiction).toBe("eu");
    expect(() => parseFlags(["--jurisdiction", "EU/x"], ["jurisdiction"])).toThrow();
  });
});

describe("Redactor", () => {
  it("replaces a secret that contains another one whole", () => {
    const redactor = new Redactor();
    redactor.add("secret-value");
    redactor.add("secret-value-longer");

    expect(redactor.text("a secret-value-longer b secret-value")).toBe("a [redacted] b [redacted]");
  });
});

describe("spawnRunner", () => {
  it("passes input on standard input, not in the arguments", async () => {
    const result = await spawnRunner(["cat"], { cwd: import.meta.dir, input: "piped value" });

    expect(result).toEqual({ code: 0, stdout: "piped value", stderr: "" });
  });

  it("does not wait for a program it starts in the background", async () => {
    const started = Date.now();
    const stays = [process.execPath, "-e", "setTimeout(() => {}, 5000)"];

    const result = await spawnRunner(stays, { cwd: import.meta.dir, background: true });

    expect(result.code).toBe(0);
    expect(Date.now() - started).toBeLessThan(4000);
  });

  it("reports a program that is not there", async () => {
    const result = await spawnRunner(["kaipu-no-such-program"], { cwd: import.meta.dir });

    expect(result.code).toBe(127);
  });
});

/** A runner that records what it was asked and answers with `stdout`. */
function recording(stdout = "") {
  const inputs: Array<string | undefined> = [];
  const run: Runner = async (_command, options) => {
    inputs.push(options.input);
    return { code: 0, stdout, stderr: "" };
  };
  return { inputs, convex: new ConvexCli("/repo", run, new Redactor(), "production") };
}

describe("ConvexCli", () => {
  it("reads variable names on lines that end in CRLF", async () => {
    const { convex } = recording("BETTER_AUTH_SECRET\r\nSITE_URL\r\n");

    expect([...(await convex.variableNames())]).toEqual(["BETTER_AUTH_SECRET", "SITE_URL"]);
  });

  it("quotes values set together so that they are read back as given", async () => {
    const { convex, inputs } = recording();

    await convex.setVariables({ A: "x #y\\n", B: "it's" });

    expect(inputs).toEqual(["A='x #y\\n'\nB=`it's`"]);
    await expect(convex.setVariables({ A: "two\nlines" })).rejects.toThrow("line break");
  });
});

describe("redirectProblem", () => {
  const withWorld = (test: (world: FakeWorld) => void) => () => {
    const world = new FakeWorld();
    try {
      test(world);
    } finally {
      world.remove();
    }
  };
  const envFile = (world: FakeWorld, name: string) => `${world.root}/apps/cloud/${name}`;

  it(
    "names each variable that would send convex elsewhere, without its value",
    withWorld((world) => {
      for (const name of [
        "CONVEX_DEPLOY_KEY",
        "CONVEX_DEPLOYMENT_TOKEN",
        "CONVEX_SELF_HOSTED_URL",
        "CONVEX_SELF_HOSTED_ADMIN_KEY",
      ]) {
        const problem = redirectProblem(world.root, { [name]: "prod:some-other-1|key" });
        expect(problem).toContain(name);
        expect(problem).not.toContain("some-other");
      }
    }),
  );

  it(
    "finds them in the env files convex loads",
    withWorld((world) => {
      for (const file of [".env", ".env.local"]) {
        const path = envFile(world, file);
        writeFileSync(path, 'export CONVEX_DEPLOY_KEY="prod:some-other-1|key"\n', { flag: "a" });
        expect(redirectProblem(world.root, {})).toContain(`apps/cloud/${file}`);
        world.linkProject();
        rmSync(envFile(world, ".env"), { force: true });
      }
    }),
  );

  it(
    "accepts CONVEX_DEPLOYMENT only when it names the linked deployment",
    withWorld((world) => {
      const same = { CONVEX_DEPLOYMENT: "dev:happy-otter-123" };

      expect(redirectProblem(world.root, {})).toBeNull();
      expect(redirectProblem(world.root, same)).toBeNull();
      expect(redirectProblem(world.root, { CONVEX_DEPLOYMENT: "prod:other-1" })).toContain(
        "CONVEX_DEPLOYMENT",
      );
      world.unlinkProject();
      writeFileSync(envFile(world, ".env"), "CONVEX_DEPLOYMENT=prod:other-1\n");
      expect(redirectProblem(world.root, {})).toContain("apps/cloud/.env");
    }),
  );

  it(
    "reads the same assignment convex does when there are several",
    withWorld((world) => {
      writeFileSync(
        envFile(world, ".env.local"),
        'CONVEX_DEPLOYMENT=dev:first-1\nCONVEX_DEPLOYMENT="prod:last-2" # team: a, project: b\n',
      );

      expect(linkedProject(world.root)).toMatchObject({ deployment: "prod:last-2" });
    }),
  );
});

describe("readLine", () => {
  const open = (hidden = false) => {
    const input = new PassThrough();
    const output = new PassThrough();
    let shown = "";
    output.on("data", (chunk) => (shown += String(chunk)));
    return { input, answer: readLine("Name: ", hidden, input, output), screen: () => shown };
  };

  it("gives back the line that was typed", async () => {
    const { input, answer } = open();
    input.write("Kaipu\r");

    expect(await answer).toBe("Kaipu");
  });

  it("draws a visible prompt again when the line is edited", async () => {
    const { input, answer, screen } = open();
    input.write("ab");
    input.write("\x1b[D");
    input.write("\x7f");
    input.write("\r");

    expect(await answer).toBe("b");
    // Readline clears from the start of the line to redraw it.
    const redrawn = screen().split("\x1b[0J").at(-1);
    expect(redrawn).toContain("Name: b");
  });

  it("shows the prompt of a hidden question once, and not the answer", async () => {
    const { input, answer, screen } = open(true);
    input.write("secret\r");

    expect(await answer).toBe("secret");
    expect(screen()).toBe("Name: \n");
  });

  it("is an error on Ctrl-D, shown or hidden", async () => {
    for (const hidden of [false, true]) {
      const { input, answer } = open(hidden);
      input.write("\x04");

      await expect(answer).rejects.toThrow(InputClosedError);
    }
  });

  it("is an error when the input ends", async () => {
    const { input, answer } = open();
    input.end();

    await expect(answer).rejects.toThrow(InputClosedError);
  });
});

describe("a question without a terminal", () => {
  const terminal = { interactive: false, ask: async () => "", askHidden: async () => "" };
  const prompter = new Prompter(terminal, false, () => {});
  const message = (question: Promise<unknown>) =>
    question.then(
      () => "",
      (error: Error) => error.message,
    );

  it("suggests --yes only when there is an answer it would take", async () => {
    expect(await message(prompter.text("Name", { fallback: "Kaipu" }))).toContain("--yes");
    expect(await message(prompter.confirm("Go on?", false))).toContain("--yes");
    expect(await message(prompter.secret("Key", true))).toContain("--yes");
    expect(await message(prompter.text("Emails"))).not.toContain("--yes");
    expect(await message(prompter.secret("Key", false))).not.toContain("--yes");
  });

  it("lets a custom rule accept an empty answer", async () => {
    const interactive = new Prompter(
      { interactive: true, ask: async () => "", askHidden: async () => "" },
      false,
      () => {},
    );

    expect(
      await interactive.text("More", {
        fallback: "",
        problem: (value) => (value === "" ? null : "Not allowed."),
      }),
    ).toBe("");
  });
});
