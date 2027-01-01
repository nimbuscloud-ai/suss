import { Node, SyntaxKind } from "ts-morph";
import { describe, expect, it, vi } from "vitest";

import { accessContextFor, ResolutionStore } from "@suss/adapter-typescript";
import { effectsOverFile, packWithOnly } from "@suss/pack-harness";
import { createTestProject } from "@suss/test-project";

import nodeRuntimePack from "./index.js";
import { compiledReads, runtimeReadMatches } from "./runtimeReads.js";
import { schemaReadMatches } from "./schemaReads.js";

import type { Effect } from "@suss/behavioral-ir";
import type { AccessRecognizer } from "@suss/extractor";
import type { Project, SourceFile } from "ts-morph";
import type { DeploymentOptions } from "./configBinding.js";

/** The two environment chains and the schema chains, in the pack's order. */
function envRecognizers(where: DeploymentOptions = {}): AccessRecognizer[] {
  return [
    ...compiledReads(runtimeReadMatches(where).environment),
    ...compiledReads(schemaReadMatches(where)),
  ];
}

const raise = (msg: string): never => {
  throw new Error(msg);
};

function makeProject(userSource: string): SourceFile {
  const project = createTestProject();
  return project.createSourceFile("user.ts", userSource);
}

/**
 * The store the adapter hands a recognizer, over the whole project: a
 * question about a parameter is answered from the files that call it,
 * which no query starting at the parameter reaches on its own.
 */
function storeOver(project: Project): ResolutionStore {
  const store = ResolutionStore.forPacks([nodeRuntimePack()]);
  store.notePossibleCallers(
    project.getSourceFiles().filter((one) => !one.isInNodeModules()),
  );
  return store;
}

function recognizeWith(
  recognizers: AccessRecognizer[],
  sourceFile: SourceFile,
  resolution?: ResolutionStore,
): Effect[] {
  // The adapter's dispatch states an effect once when a helper call and
  // the bracket read behind it give the same one.
  const seen = new Set<string>();
  return effectsOverFile(
    sourceFile,
    packWithOnly(nodeRuntimePack(), { access: recognizers }),
    resolution,
  ).filter((effect) => {
    const key = JSON.stringify(effect);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

/**
 * The adapter's context with no store in it, which is what a caller of
 * the adapter's library entry points without a run gets.
 */
function recognizeWithoutStore(sourceFile: SourceFile): Effect[] {
  const recognizers = envRecognizers();
  const effects: Effect[] = [];
  sourceFile.forEachDescendant((node) => {
    if (Node.isPropertyAccessExpression(node) || Node.isCallExpression(node)) {
      const ctx = accessContextFor(node, sourceFile);
      for (const recognizer of recognizers) {
        effects.push(...(recognizer(node, ctx) ?? []));
      }
    }
  });
  return effects;
}

function recognizeAll(sourceFile: SourceFile): Effect[] {
  return recognizeWith(envRecognizers(), sourceFile);
}

/** Every read the recognizer finds with the store the adapter would give it. */
function recognizeWithStore(sourceFile: SourceFile): Effect[] {
  return recognizeWith(
    envRecognizers(),
    sourceFile,
    storeOver(sourceFile.getProject()),
  );
}

/** The name and whether it is defaulted, for each read that says which variable. */
function namedReadsIn(sourceFile: SourceFile): Array<[string, boolean]> {
  return configReadEffectsOf(recognizeAll(sourceFile)).map((read) => [
    read.interaction.name,
    read.interaction.defaulted,
  ]);
}

/**
 * The reads that say which variable. A helper's own `process.env[name]`
 * records a read with no name, which `namelessReadsOf` returns.
 */
function configReadEffectsOf(effects: Effect[]): Array<
  Extract<Effect, { type: "interaction" }> & {
    interaction: { class: "config-read"; name: string };
  }
> {
  return allConfigReadsOf(effects).filter(
    (
      e,
    ): e is typeof e & {
      interaction: { class: "config-read"; name: string };
    } => e.interaction.name !== null,
  );
}

/** How each read with no name was written, as `process.env[name]`. */
function namelessReadsOf(effects: Effect[]): string[] {
  return allConfigReadsOf(effects)
    .filter((e) => e.interaction.name === null)
    .map((e) => e.callee ?? "");
}

function allConfigReadsOf(effects: Effect[]): Array<
  Extract<Effect, { type: "interaction" }> & {
    interaction: { class: "config-read" };
  }
> {
  const out: Array<
    Extract<Effect, { type: "interaction" }> & {
      interaction: { class: "config-read" };
    }
  > = [];
  for (const e of effects) {
    if (e.type === "interaction" && e.interaction.class === "config-read") {
      out.push(
        e as Extract<Effect, { type: "interaction" }> & {
          interaction: { class: "config-read" };
        },
      );
    }
  }
  return out;
}

describe("env-var recognizer — happy path", () => {
  it("recognizes process.env.X reads", () => {
    const file = makeProject(`
      const key = process.env.STRIPE_API_KEY;
    `);
    const reads = configReadEffectsOf(recognizeAll(file));
    expect(reads).toHaveLength(1);
    expect(reads[0]?.interaction).toMatchObject({
      class: "config-read",
      name: "STRIPE_API_KEY",
      defaulted: false,
    });
  });

  it("recognizes process.env.X inside an arg position", () => {
    const file = makeProject(`
      function send(_key: string | undefined) {}
      send(process.env.QUEUE_URL);
    `);
    const reads = configReadEffectsOf(recognizeAll(file));
    expect(reads).toHaveLength(1);
    expect(reads[0]?.interaction.name).toBe("QUEUE_URL");
  });

  it("marks defaulted=true when used with ?? fallback", () => {
    const file = makeProject(`
      const port = process.env.PORT ?? "3000";
    `);
    const reads = configReadEffectsOf(recognizeAll(file));
    expect(reads).toHaveLength(1);
    expect(reads[0]?.interaction).toMatchObject({
      name: "PORT",
      defaulted: true,
    });
  });

  it("records the value a read falls back to when it settles to one", () => {
    const file = makeProject(`
      const STAGE_DEFAULT = "dev";
      declare function other(): string;
      const stage = process.env.STAGE ?? STAGE_DEFAULT;
      const timeout = Number(process.env.TIMEOUT || 60);
      const region = process.env.REGION?.trim() || "eu-west-1";
      const { DEBUG = false } = process.env;
      const label = process.env.LABEL ?? other();
      const bucket = process.env.BUCKET;
    `);
    const reads = configReadEffectsOf(recognizeWithStore(file)).map((e) => [
      e.interaction.name,
      e.interaction.default,
    ]);
    expect(reads).toEqual([
      ["STAGE", "dev"],
      ["TIMEOUT", 60],
      ["REGION", "eu-west-1"],
      ["DEBUG", false],
      ["LABEL", undefined],
      ["BUCKET", undefined],
    ]);
  });

  it("does NOT mark defaulted when env-var is the FALLBACK side of ??", () => {
    const file = makeProject(`
      function getPort(): string | undefined { return undefined; }
      const port = getPort() ?? process.env.PORT;
    `);
    const reads = configReadEffectsOf(recognizeAll(file));
    expect(reads).toHaveLength(1);
    expect(reads[0]?.interaction.defaulted).toBe(false);
  });

  it("marks defaulted=true when used with || fallback", () => {
    const file = makeProject(`
      const port = process.env.PORT || "3000";
    `);
    const reads = configReadEffectsOf(recognizeAll(file));
    expect(reads[0]?.interaction.defaulted).toBe(true);
  });

  it("marks every read before the tail of a || chain defaulted", () => {
    const file = makeProject(`
      const endpoint =
        process.env.SERVICE_ENDPOINT || process.env.GLOBAL_ENDPOINT || undefined;
    `);
    const reads = configReadEffectsOf(recognizeAll(file));
    expect(
      reads.map((r) => [r.interaction.name, r.interaction.defaulted]),
    ).toEqual([
      ["SERVICE_ENDPOINT", true],
      ["GLOBAL_ENDPOINT", true],
    ]);
  });

  it("marks a variable tested by && as defaulted, and not one added to a text", () => {
    const file = makeProject(`
      declare function warm(): void;
      const gated = process.env.FEATURE_ON && warm();
      const label = process.env.STAGE + "-suffix";
    `);
    const reads = configReadEffectsOf(recognizeAll(file));
    expect(reads.map((r) => r.interaction.defaulted)).toEqual([true, false]);
  });

  it("looks a helper's callers up once and reuses the answer", () => {
    const file = makeProject(`
      function requireEnv(name: string): string | undefined {
        return process.env[name];
      }
      const table = requireEnv("TABLE_NAME");
    `);
    const first = configReadEffectsOf(recognizeAll(file));
    const second = configReadEffectsOf(recognizeAll(file));
    expect(second.map((r) => r.interaction.name)).toEqual(
      first.map((r) => r.interaction.name),
    );
  });

  it("sees through parentheses around the read", () => {
    const file = makeProject(`
      const port = (process.env.PORT) || "3000";
    `);
    const reads = configReadEffectsOf(recognizeAll(file));
    expect(reads[0]?.interaction.defaulted).toBe(true);
  });

  it("does NOT mark defaulted when env-var ends a || chain", () => {
    const file = makeProject(`
      function fromFlag(): string | undefined { return undefined; }
      const port = fromFlag() || process.env.PORT;
    `);
    const reads = configReadEffectsOf(recognizeAll(file));
    expect(reads[0]?.interaction.defaulted).toBe(false);
  });

  it("recognizes a bracket read, which the pack has always documented", () => {
    const file = makeProject(`
      const url = process.env["SERVICE_URL"];
    `);
    const reads = configReadEffectsOf(recognizeAll(file));
    expect(reads).toHaveLength(1);
    expect(reads[0]?.interaction).toMatchObject({
      name: "SERVICE_URL",
      defaulted: false,
    });
  });

  it("marks a bracket read defaulted when it carries a ?? fallback", () => {
    const file = makeProject(`
      const url = process.env["SERVICE_URL"] ?? "http://localhost";
    `);
    const reads = configReadEffectsOf(recognizeAll(file));
    expect(reads[0]?.interaction.defaulted).toBe(true);
  });

  it("names a bracket read the way it names a dotted one", () => {
    const file = makeProject(`
      const url = process.env["SERVICE_URL"];
    `);
    const reads = configReadEffectsOf(recognizeAll(file));
    expect(reads[0]?.callee).toBe("process.env.SERVICE_URL");
  });

  it("reports nothing for an index it cannot read back as a name", () => {
    const file = makeProject(`
      declare const key: string;
      const value = process.env[key];
    `);
    expect(configReadEffectsOf(recognizeWithStore(file))).toEqual([]);
  });

  it("reports nothing for an index that names no variable", () => {
    const file = makeProject(`
      const value = process.env[""];
    `);
    expect(configReadEffectsOf(recognizeAll(file))).toEqual([]);
  });

  it("recognizes every variable destructured off process.env", () => {
    const file = makeProject(`
      const { AWS_REGION, SERVICE_URL: url } = process.env;
    `);
    const reads = configReadEffectsOf(recognizeAll(file));
    expect(reads.map((r) => r.interaction.name).sort()).toEqual([
      "AWS_REGION",
      "SERVICE_URL",
    ]);
  });

  it("marks a destructured read defaulted when the binding supplies one", () => {
    const file = makeProject(`
      const { PORT = "3000", HOST } = process.env;
    `);
    const reads = configReadEffectsOf(recognizeAll(file));
    const byName = new Map(reads.map((r) => [r.interaction.name, r]));
    expect(byName.get("PORT")?.interaction.defaulted).toBe(true);
    expect(byName.get("HOST")?.interaction.defaulted).toBe(false);
  });

  it("marks a read defaulted when the program only uses it behind a presence test", () => {
    const file = makeProject(`
      declare function lookUpVersionElsewhere(): void;
      declare function enableFeature(): void;
      declare function noCache(): void;
      declare function useCache(url: string): void;
      let resolved: string | undefined;
      export function initVersion() {
        const version = process.env.APP_VERSION;
        if (version) {
          resolved = version;
          return;
        }
        lookUpVersionElsewhere();
      }
      export function start() {
        if (process.env.FEATURE_FLAG) {
          enableFeature();
        }
        const region = process.env.REGION !== undefined ? process.env.REGION : "us-east-1";
        if (!process.env.CACHE_URL) {
          return noCache();
        }
        useCache(process.env.CACHE_URL);
      }
    `);
    // The second read of REGION and of CACHE_URL is the same effect, and
    // `recognizeWith` keeps one of each.
    expect(namedReadsIn(file)).toEqual([
      ["APP_VERSION", true],
      ["FEATURE_FLAG", true],
      ["REGION", true],
      ["CACHE_URL", true],
    ]);
  });

  it("leaves a read undefaulted when a missing value falls through to a throw", () => {
    const file = makeProject(`
      export const analyticsUrl = (): string => {
        const url = process.env.ANALYTICS_URL;
        if (url) return url;
        throw new Error("ANALYTICS_URL environment variable is not set.");
      };
      export function requireRegion(): void {
        if (!process.env.REGION) {
          throw new Error("REGION is required");
        }
      }
    `);
    expect(namedReadsIn(file)).toEqual([
      ["ANALYTICS_URL", false],
      ["REGION", false],
    ]);
  });

  it("leaves a read undefaulted when its local is also used outside the test", () => {
    const file = makeProject(`
      declare function use(value: string | undefined): void;
      export function start() {
        const url = process.env.SERVICE_URL;
        if (url) {
          use(url);
        }
        use(url);
      }
    `);
    const reads = configReadEffectsOf(recognizeAll(file));
    expect(reads[0]?.interaction.defaulted).toBe(false);
  });

  it("marks a destructured read defaulted when its local is used only behind a test", () => {
    const file = makeProject(`
      declare function use(value: string): void;
      export function start() {
        const { PORT, HOST } = process.env;
        if (PORT) {
          use(PORT);
        }
        use(HOST ?? "localhost");
        use(String(HOST));
      }
    `);
    const reads = configReadEffectsOf(recognizeAll(file));
    const byName = new Map(reads.map((r) => [r.interaction.name, r]));
    expect(byName.get("PORT")?.interaction.defaulted).toBe(true);
    expect(byName.get("HOST")?.interaction.defaulted).toBe(false);
  });

  it("names no variable for a rest element, which stands for the others", () => {
    const file = makeProject(`
      const { PORT, ...rest } = process.env;
    `);
    const reads = configReadEffectsOf(recognizeAll(file));
    expect(reads.map((r) => r.interaction.name)).toEqual(["PORT"]);
  });

  it("names no variable for a computed binding it cannot read back", () => {
    const file = makeProject(`
      declare const key: string;
      const { [key]: value } = process.env;
    `);
    expect(configReadEffectsOf(recognizeAll(file))).toEqual([]);
  });

  it("names no variable for a binding whose property name is empty", () => {
    const file = makeProject(`
      const { "": value } = process.env;
    `);
    expect(configReadEffectsOf(recognizeAll(file))).toEqual([]);
  });

  it("reports nothing when process.env is bound whole rather than destructured", () => {
    const file = makeProject(`
      const settings = process.env;
    `);
    expect(configReadEffectsOf(recognizeAll(file))).toEqual([]);
  });

  it("reports a dotted read once, though the walk visits both its nodes", () => {
    const file = makeProject(`
      const key = process.env.STRIPE_API_KEY;
    `);
    expect(configReadEffectsOf(recognizeAll(file))).toHaveLength(1);
  });

  it("recognizes multiple env reads in one file", () => {
    const file = makeProject(`
      const a = process.env.AWS_REGION;
      const b = process.env.STRIPE_KEY;
      const c = process.env.DATABASE_URL;
    `);
    const reads = configReadEffectsOf(recognizeAll(file));
    expect(reads.map((r) => r.interaction.name).sort()).toEqual([
      "AWS_REGION",
      "DATABASE_URL",
      "STRIPE_KEY",
    ]);
  });

  it("emits a config-read binding with runtime-config semantics", () => {
    const file = makeProject(`
      const x = process.env.FOO;
    `);
    const read = configReadEffectsOf(recognizeAll(file))[0] ?? raise("no read");
    expect(read.binding.semantics).toEqual({ name: "runtime-config" });
    expect(read.binding.recognition).toBe("@suss/runtime-node");
  });

  it("names an instance only where a run configured one", () => {
    const file = makeProject(`
      const x = process.env.FOO;
    `);
    const recognizers = envRecognizers({ instanceName: "ReportJob" });
    const read =
      configReadEffectsOf(recognizeWith(recognizers, file))[0] ??
      raise("no read");
    expect(read.binding.semantics).toEqual({
      name: "runtime-config",
      instanceName: "ReportJob",
    });
  });

  it("threads deploymentTarget option into the binding", () => {
    const file = makeProject(`
      const x = process.env.FOO;
    `);
    const recognizers = envRecognizers({ deploymentTarget: "ecs-task" });
    const read =
      configReadEffectsOf(recognizeWith(recognizers, file))[0] ??
      raise("no read");
    expect(read.binding.semantics).toMatchObject({
      deploymentTarget: "ecs-task",
    });
  });

  it("hands the pack's options to a read and to a schema's keys alike", () => {
    const file = makeProject(`
      import { z } from "zod";
      export const host = process.env.HOST;
      export const config = z.object({ PORT: z.string() }).parse(process.env);
    `);
    const pack = nodeRuntimePack({
      deploymentTarget: "lambda",
      instanceName: "ReportJob",
    });
    const reads = configReadEffectsOf(
      effectsOverFile(
        file,
        packWithOnly(pack, { access: pack.accessRecognizers ?? [] }),
        storeOver(file.getProject()),
      ),
    );
    expect(
      reads.map((read) => [read.interaction.name, read.binding.semantics]),
    ).toEqual([
      [
        "HOST",
        {
          name: "runtime-config",
          deploymentTarget: "lambda",
          instanceName: "ReportJob",
        },
      ],
      [
        "PORT",
        {
          name: "runtime-config",
          deploymentTarget: "lambda",
          instanceName: "ReportJob",
        },
      ],
    ]);
  });
});

describe("env-var recognizer — rejection cases", () => {
  it("ignores property accesses that aren't process.env.X", () => {
    const file = makeProject(`
      const obj = { env: { X: "y" } };
      const x = obj.env.X;
      const y = process.argv;
      const z = process.platform;
    `);
    expect(configReadEffectsOf(recognizeAll(file))).toEqual([]);
  });

  it("ignores process.env.X.toString() (the .X is the chain root, not the leaf)", () => {
    const file = makeProject(`
      const x = process.env.NODE_ENV?.toString();
    `);
    // Should match process.env.NODE_ENV but not the .toString() chain.
    const reads = configReadEffectsOf(recognizeAll(file));
    expect(reads).toHaveLength(1);
    expect(reads[0]?.interaction.name).toBe("NODE_ENV");
  });
});

describe("an assignment to the environment", () => {
  it("records no read where the program sets a variable, dotted or bracketed", () => {
    const file = makeProject(`
      process.env.LOG_LEVEL = "fatal";
      process.env["RELEASE"] = "1.0.0";
      import.meta.env.VITE_MODE = "test";
      process.env.NODE_PATH = process.env.NODE_PATH ?? "/usr/lib";
    `);
    expect(namedReadsIn(file)).toEqual([["NODE_PATH", true]]);
  });

  it("still reads a variable an operator reads before it sets it", () => {
    const file = makeProject(`
      process.env.SUFFIX += "-local";
    `);
    expect(namedReadsIn(file)).toEqual([["SUFFIX", false]]);
  });

  it("records no read at a call to a helper that only sets the variable it is given", () => {
    const sourceFile = makeProject(`
      function setEnv(name: string, value: string): void {
        process.env[name] = value;
      }
      function ensureEnv(name: string): string {
        if (!process.env[name]) {
          process.env[name] = "on";
        }
        return process.env[name] ?? "";
      }
      export function configure(): string {
        setEnv("SET_ONLY", "1");
        return ensureEnv("READ_TOO");
      }
    `);
    const effects = recognizeWithStore(sourceFile);
    expect([
      configReadEffectsOf(effects).map((read) => read.interaction.name),
      namelessReadsOf(effects),
    ]).toEqual([["READ_TOO"], ["process.env[name]", "process.env[name]"]]);
  });
});

describe("node runtime pack — env-var wiring", () => {
  it("reads process.env.X once across every recognizer the pack has", () => {
    const pack = nodeRuntimePack();
    const recognizers = pack.accessRecognizers ?? raise("no recognizers");
    const file = makeProject(`
      const x = process.env.FOO;
    `);
    const reads = configReadEffectsOf(recognizeWith(recognizers, file));
    expect(reads).toHaveLength(1);
    expect(reads[0]?.interaction.name).toBe("FOO");
  });

  it("does not mark defaulted a read that is compared or is itself the fallback", () => {
    const file = makeProject(`
      const same = process.env.MODE === "production";
      const fallback = readFile() ?? process.env.BACKUP_PATH;
    `);
    expect(namedReadsIn(file)).toEqual([
      ["MODE", false],
      ["BACKUP_PATH", false],
    ]);
  });

  it("reads a dotted read off a parameter the environment is its default or a caller's argument for", () => {
    const sourceFile = makeProject(`
      export function portFrom(env: NodeJS.ProcessEnv = process.env): string {
        return env.PORT ?? "3000";
      }
      function hostFrom(source: NodeJS.ProcessEnv): string | undefined {
        return source.HOST;
      }
      export const host = hostFrom(process.env);
      export function other(settings: { PORT?: string }) {
        return settings.PORT;
      }
    `);
    const reads = configReadEffectsOf(recognizeWithStore(sourceFile));
    expect(
      reads.map((read) => [
        read.callee,
        read.interaction.defaulted,
        read.interaction.default ?? null,
      ]),
    ).toEqual([
      ["process.env.PORT", true, "3000"],
      ["process.env.HOST", false, null],
    ]);
  });

  it("declares a version stamp so the merge invalidates warm caches", () => {
    expect(nodeRuntimePack().version).toBe("0.14.0");
    expect(nodeRuntimePack().runtimeEnvVars).toContain("NODE_OPTIONS");
    expect(nodeRuntimePack().runtimeEnvVars).toContain("NODE_EXTRA_CA_CERTS");
    expect(nodeRuntimePack().runtimeEnvVars).not.toContain("NODE_OPTION_TYPO");
  });

  it("reads the environment off a local that later writes replace, wherever the read is", () => {
    const sourceFile = makeProject(`
      export function settings(given) {
        let data: any = process.env;
        if (given.file) {
          data = { ...data, ...parsed(given.file) };
        }
        if (data.IN_A_CONDITION) { log("set"); }
        data = {
          ...data,
          ...((data.IN_A_SPREAD || data.IN_AN_OR) && fromUrl(data)),
          label: \`at \${data.IN_A_TEMPLATE}\`,
        };
        return data;
      }
      export function replaced() {
        let data: any = process.env;
        data = { host: "b" };
        return data.NOT_THE_ENVIRONMENT;
      }
    `);
    const reads = configReadEffectsOf(recognizeAll(sourceFile));
    expect(reads.map((read) => read.interaction.name).sort()).toEqual([
      "IN_AN_OR",
      "IN_A_CONDITION",
      "IN_A_SPREAD",
      "IN_A_TEMPLATE",
    ]);
  });

  it("reads the environment off a parameter that a second file replaces for some callers", () => {
    const settings = makeProject(`
      export function settings(data) {
        if (data.FROM_FILE) {
          data = { ...data, ...parsed(data.FROM_FILE) };
        }
        return { ...(data.IN_A_SPREAD && fromUrl(data)) };
      }
    `);
    settings.getProject().createSourceFile(
      "main.ts",
      `
      import { settings } from "./user";
      export const all = settings(process.env);
    `,
    );
    const reads = configReadEffectsOf(recognizeAll(settings));
    expect(reads.map((read) => read.interaction.name).sort()).toEqual([
      "FROM_FILE",
      "IN_A_SPREAD",
    ]);
  });

  it("follows a literal through a one-argument helper into a computed read", () => {
    const sourceFile = makeProject(`
      function requireEnv(name: string): string {
        const value = process.env[name];
        if (!value) throw new Error(name);
        return value;
      }
      export const table = requireEnv("TABLE_NAME");
      export const queue = requireEnv("QUEUE_URL");
    `);
    const reads = configReadEffectsOf(recognizeAll(sourceFile));
    expect(reads.map((read) => read.interaction.name).sort()).toEqual([
      "QUEUE_URL",
      "TABLE_NAME",
    ]);
  });

  it("anchors the read at the call that passed the literal", () => {
    const sourceFile = makeProject(`
      function requireEnv(name: string): string {
        return process.env[name] ?? "";
      }
      export const table = requireEnv("TABLE_NAME");
    `);
    const store = storeOver(sourceFile.getProject());
    const call =
      sourceFile
        .getDescendantsOfKind(SyntaxKind.CallExpression)
        .find((one) => one.getText() === 'requireEnv("TABLE_NAME")') ??
      raise("no call");
    const ctx = accessContextFor(call, sourceFile, store);
    const reads = configReadEffectsOf(
      envRecognizers().flatMap((recognizer) => recognizer(call, ctx) ?? []),
    );
    expect(
      reads.map((read) => [read.interaction.name, read.interaction.defaulted]),
    ).toEqual([["TABLE_NAME", true]]);
  });

  it("says nothing about a computed read of something other than the parameter", () => {
    const sourceFile = makeProject(`
      function requireEnv(name: string): string {
        const other = pick();
        return process.env[other] ?? "";
      }
      export const table = requireEnv("TABLE_NAME");
    `);
    expect(configReadEffectsOf(recognizeWithStore(sourceFile))).toEqual([]);
  });

  it("follows a helper written as an arrow on a const", () => {
    const sourceFile = makeProject(`
      const requireEnv = (name: string): string => process.env[name] ?? "";
      export const table = requireEnv("TABLE_NAME");
    `);
    const reads = configReadEffectsOf(recognizeAll(sourceFile));
    expect(reads.map((read) => read.interaction.name)).toEqual(["TABLE_NAME"]);
  });

  it("follows a helper called where it is written", () => {
    const sourceFile = makeProject(`
      export const table = ((name: string) => process.env[name] ?? "")("TABLE_NAME");
    `);
    const reads = configReadEffectsOf(recognizeWithStore(sourceFile));
    expect(reads.map((read) => read.interaction.name)).toEqual(["TABLE_NAME"]);
  });

  it("says nothing about a computed read of a non-name expression", () => {
    const sourceFile = makeProject(`
      export const value = process.env[compute()] ?? "";
    `);
    expect(configReadEffectsOf(recognizeAll(sourceFile))).toEqual([]);
  });

  it("says nothing about a computed read whose index no caller settles", () => {
    const sourceFile = makeProject(`
      function requireEnv(name: string): string {
        return process.env[name] ?? "";
      }
      export const table = requireEnv(pickName());
    `);
    expect(configReadEffectsOf(recognizeWithStore(sourceFile))).toEqual([]);
  });

  it("never asks what an argument is worth when the callee reads no env var", () => {
    const sourceFile = makeProject(`
      function log(message: string): void { return; }
      function label(): string { return "started"; }
      log(label());
    `);
    const store = storeOver(sourceFile.getProject());
    const asked = vi.spyOn(store, "resolveCallable");
    const reads = configReadEffectsOf(
      recognizeWith(envRecognizers(), sourceFile, store),
    );
    expect(reads).toEqual([]);
    expect(asked).not.toHaveBeenCalled();
  });

  it("follows a literal across two helpers, each handing its parameter on", () => {
    const sourceFile = makeProject(`
      function requireEnv(name: string): string {
        return process.env[name] ?? "";
      }
      function getEnv(key: string): string {
        return requireEnv(key);
      }
      export const table = getEnv("TABLE_NAME");
    `);
    const reads = configReadEffectsOf(recognizeWithStore(sourceFile));
    expect(reads.map((read) => read.interaction.name)).toEqual(["TABLE_NAME"]);
  });

  it("stops rather than going round two helpers that call each other", () => {
    const sourceFile = makeProject(`
      function one(name: string): string {
        return two(name);
      }
      function two(name: string): string {
        return process.env[name] ?? one(name);
      }
    `);
    expect(configReadEffectsOf(recognizeAll(sourceFile))).toEqual([]);
  });

  it("stops going round two forwarding helpers even once a literal reaches them", () => {
    const sourceFile = makeProject(`
      function one(name: string): string {
        return two(name);
      }
      function two(name: string): string {
        return one(name);
      }
      export const table = one("TABLE_NAME");
    `);
    expect(configReadEffectsOf(recognizeWithStore(sourceFile))).toEqual([]);
  });

  it("follows a literal into a method helper", () => {
    const sourceFile = makeProject(`
      class Config {
        get(key: string): string {
          return process.env[key] ?? "";
        }
      }
      const config = new Config();
      export const table = config.get("TABLE_NAME");
    `);
    const reads = configReadEffectsOf(recognizeAll(sourceFile));
    expect(reads.map((read) => read.interaction.name)).toEqual(["TABLE_NAME"]);
  });

  it("reads a name a caller keeps in a const", () => {
    const sourceFile = makeProject(`
      function requireEnv(name: string): string {
        return process.env[name] ?? "";
      }
      const TABLE_KEY = "TABLE_NAME";
      export const table = requireEnv(TABLE_KEY);
    `);
    const reads = configReadEffectsOf(recognizeAll(sourceFile));
    expect(reads.map((read) => read.interaction.name)).toEqual(["TABLE_NAME"]);
  });

  it("reads a name kept in a let, taking the last value written to it", () => {
    const sourceFile = makeProject(`
      function requireEnv(name: string): string {
        return process.env[name] ?? "";
      }
      let key = "TABLE_NAME";
      key = "OTHER_TABLE";
      export const table = requireEnv(key);
    `);
    const reads = configReadEffectsOf(recognizeAll(sourceFile));
    expect(reads.map((read) => read.interaction.name)).toEqual(["OTHER_TABLE"]);
  });

  it("reads a name a caller builds from a prefix and a constant", () => {
    const sourceFile = makeProject(`
      function requireEnv(name: string): string {
        return process.env[name] ?? "";
      }
      const suffix = "TABLE";
      export const table = requireEnv("APP_" + suffix);
    `);
    const reads = configReadEffectsOf(recognizeAll(sourceFile));
    expect(reads.map((read) => read.interaction.name)).toEqual(["APP_TABLE"]);
  });

  it("says nothing about a caller that passes the helper no name at all", () => {
    const sourceFile = makeProject(`
      function requireEnv(name: string): string {
        return process.env[name] ?? "";
      }
      export function boot() {
        return requireEnv();
      }
    `);
    expect(configReadEffectsOf(recognizeAll(sourceFile))).toEqual([]);
  });

  it("says nothing for a name only the run would know, passed at module scope", () => {
    const sourceFile = makeProject(`
      function requireEnv(name: string): string {
        return process.env[name] ?? "";
      }
      declare const key: string;
      export const table = requireEnv(key);
    `);
    expect(configReadEffectsOf(recognizeAll(sourceFile))).toEqual([]);
  });
});

describe("a helper that takes any number of arguments", () => {
  const read = "function read(key) { return process.env[key]; }";

  it.each<[string, string, string]>([
    [
      "reads one by its position",
      "function pull(...args) { return process.env[args[0]]; }",
      'pull("KEY")',
    ],
    [
      "takes one out of the list",
      "function pull(...args) { const [first, key] = args; return process.env[key]; }",
      'pull("other", "KEY")',
    ],
    [
      "takes one out where the parameter is written",
      "function pull(...[first, key]) { return process.env[key]; }",
      'pull("other", "KEY")',
    ],
    [
      "has another parameter first",
      "function pull(first, ...rest) { return process.env[rest[0]]; }",
      'pull("other", "KEY")',
    ],
    [
      "passes them all on",
      `${read}\nfunction pull(...args) { return read(...args); }`,
      'pull("KEY")',
    ],
    [
      "passes them on after an argument of its own",
      "function second(first, key) { return process.env[key]; }\nfunction pull(...args) { return second(1, ...args); }",
      'pull("KEY")',
    ],
    [
      "passes one of them on",
      `${read}\nfunction pull(...args) { return read(args[1]); }`,
      'pull("other", "KEY")',
    ],
    [
      "reads one in a function inside it",
      "function pull(...args) { return () => process.env[args[0]]; }",
      'pull("KEY")()',
    ],
  ])("%s", (_name, helper, call) => {
    const sourceFile = makeProject(`${helper}\nexport const value = ${call};`);
    expect(namesReadIn(sourceFile)).toEqual(["KEY"]);
  });

  it.each<[string, string]>([
    ["shift", "args.shift(); return process.env[args[0]];"],
    ["a write to an entry", 'args[0] = "B"; return process.env[args[0]];'],
    ["another list", 'args = ["B"]; return process.env[args[0]];'],
    ["unshift", 'args.unshift("B"); return process.env[args[0]];'],
  ])("says nothing about an entry after %s", (_name, body) => {
    const sourceFile = makeProject(
      `function pull(...args) { ${body} }\nexport const value = pull("A", "C");`,
    );
    expect(namesReadIn(sourceFile)).not.toContain("A");
  });

  it("gives no position to an argument after a spread", () => {
    const sourceFile = makeProject(`
      function pull(first, key, last) { return process.env[key]; }
      export const value = pull(...["other", "KEY"], "LAST");
    `);
    expect(namesReadIn(sourceFile)).not.toContain("LAST");
  });
});

/** The variables a file reads, by name. */
function namesReadIn(file: SourceFile): string[] {
  return configReadEffectsOf(recognizeWithStore(file))
    .map((read) => read.interaction.name)
    .sort();
}

describe("a method that calls find by its name", () => {
  const CLASSES = `
    class Settings {
      load(key: string) { return process.env[key]; }
    }
    class Cache {
      load(key: string) { return key; }
    }
    export const region = () => new Settings().load("REGION");
    export const cached = () => new Cache().load("CACHED");
  `;
  const readsIn = (source: string) =>
    allConfigReadsOf(recognizeWithStore(makeProject(source))).map((read) => [
      read.interaction.name,
      read.unread,
    ]);

  it("gets the calls on its own class and none on another one", () => {
    expect(readsIn(CLASSES)).toEqual([
      [null, undefined],
      ["REGION", undefined],
    ]);
  });

  it("says that a caller may be missing when one is on something unread", () => {
    const handed = `export const handed = (source: any) => source.load("HANDED");`;

    expect(readsIn(`${CLASSES}${handed}`)).toEqual([
      [null, "unreadCaller"],
      ["REGION", undefined],
    ]);
  });
});

describe("a helper's own read, which belongs to its callers", () => {
  it("records a read with no name at the helper and the caller's name at the call", () => {
    const project = createTestProject();
    const helper = project.createSourceFile(
      "env.ts",
      `export function requireEnv(name: string): string {
        return process.env[name] ?? "";
      }`,
    );
    const handler = project.createSourceFile(
      "handler.ts",
      `import { requireEnv } from "./env.js";
      export const table = requireEnv("TABLE_NAME");`,
    );
    expect(namesReadIn(helper)).toEqual([]);
    expect(namelessReadsOf(recognizeWithStore(helper))).toEqual([
      "process.env[name]",
    ]);
    expect(namesReadIn(handler)).toEqual(["TABLE_NAME"]);
  });

  it("reads a name the caller built from a prefix and a constant at the call", () => {
    const project = createTestProject();
    const helper = project.createSourceFile(
      "env.ts",
      `export function requireEnv(name: string): string {
        return process.env[name] ?? "";
      }`,
    );
    const handler = project.createSourceFile(
      "handler.ts",
      `import { requireEnv } from "./env.js";
      const suffix = "TABLE";
      export const table = requireEnv("APP_" + suffix);`,
    );
    expect(namesReadIn(helper)).toEqual([]);
    expect(namesReadIn(handler)).toEqual(["APP_TABLE"]);
  });

  it("gives each caller its own name through a helper that hands its parameter on", () => {
    const project = createTestProject();
    const helper = project.createSourceFile(
      "env.ts",
      `function inner(name: string): string {
        return process.env[name] ?? "";
      }
      export function getEnv(key: string): string {
        return inner(key);
      }`,
    );
    const a = project.createSourceFile(
      "a.ts",
      `import { getEnv } from "./env.js";
      export const table = getEnv("TABLE_NAME");`,
    );
    const b = project.createSourceFile(
      "b.ts",
      `import { getEnv } from "./env.js";
      export const queue = getEnv("QUEUE_URL");`,
    );
    expect(namesReadIn(helper)).toEqual([]);
    expect(namesReadIn(a)).toEqual(["TABLE_NAME"]);
    expect(namesReadIn(b)).toEqual(["QUEUE_URL"]);
  });

  it("stops rather than going round two helpers that call each other", () => {
    const project = createTestProject();
    const helper = project.createSourceFile(
      "env.ts",
      `function first(name: string): string {
        return process.env[name] ?? second(name);
      }
      function second(name: string): string {
        return first(name);
      }
      export function getEnv(key: string): string {
        return first(key);
      }`,
    );
    const a = project.createSourceFile(
      "a.ts",
      `import { getEnv } from "./env.js";
      export const table = getEnv("TABLE_NAME");`,
    );
    expect(namesReadIn(helper)).toEqual([]);
    expect(namesReadIn(a)).toEqual(["TABLE_NAME"]);
  });

  it("says nothing for a name only the run would know", () => {
    const project = createTestProject();
    const helper = project.createSourceFile(
      "env.ts",
      `export function requireEnv(name: string): string {
        return process.env[name] ?? "";
      }`,
    );
    project.createSourceFile(
      "handler.ts",
      `import { requireEnv } from "./env.js";
      declare const key: string;
      export const table = requireEnv(key);`,
    );
    expect(configReadEffectsOf(recognizeWithStore(helper))).toEqual([]);
  });

  it("says nothing for a name a caller works out at run time", () => {
    const project = createTestProject();
    const helper = project.createSourceFile(
      "env.ts",
      `export function requireEnv(name: string): string {
        return process.env[name] ?? "";
      }`,
    );
    project.createSourceFile(
      "handler.ts",
      `import { requireEnv } from "./env.js";
      declare function pickName(): string;
      export function boot(): string {
        const key = pickName();
        return requireEnv(key);
      }`,
    );
    expect(configReadEffectsOf(recognizeWithStore(helper))).toEqual([]);
  });

  it("says nothing when the recognizer runs without a store", () => {
    const project = createTestProject();
    const helper = project.createSourceFile(
      "env.ts",
      `export function requireEnv(name: string): string {
        return process.env[name] ?? "";
      }`,
    );
    project.createSourceFile(
      "handler.ts",
      `import { requireEnv } from "./env.js";
      export const table = requireEnv("TABLE_NAME");`,
    );
    expect(configReadEffectsOf(recognizeWithoutStore(helper))).toEqual([]);
  });
});

describe("a helper call resolved from the caller's side", () => {
  it("reads the variable from a file that only calls the helper", () => {
    const project = createTestProject();
    project.createSourceFile(
      "env.ts",
      `export function requireEnv(name: string): string {
        return process.env[name] ?? "";
      }`,
    );
    const handler = project.createSourceFile(
      "handler.ts",
      `import { requireEnv } from "./env.js";
      export const table = requireEnv("TABLE_NAME");`,
    );
    const reads = configReadEffectsOf(recognizeAll(handler));
    expect(reads.map((read) => read.interaction.name)).toEqual(["TABLE_NAME"]);
  });

  it("follows the literal through a helper that hands its parameter on", () => {
    const project = createTestProject();
    project.createSourceFile(
      "env.ts",
      `function inner(key: string): string {
        return process.env[key] ?? "";
      }
      export function getEnv(name: string): string {
        return inner(name);
      }`,
    );
    const handler = project.createSourceFile(
      "handler.ts",
      `import { getEnv } from "./env.js";
      export const queue = getEnv("QUEUE_URL");`,
    );
    const reads = configReadEffectsOf(recognizeWithStore(handler));
    expect(reads.map((read) => read.interaction.name)).toEqual(["QUEUE_URL"]);
  });

  it("follows the literal through a helper in a second file into a third", () => {
    const project = createTestProject();
    project.createSourceFile(
      "env.ts",
      `export function requireEnv(key: string): string {
        return process.env[key] ?? "";
      }`,
    );
    project.createSourceFile(
      "settings.ts",
      `import { requireEnv } from "./env.js";
      export function setting(name: string): string {
        return requireEnv(name);
      }`,
    );
    const handler = project.createSourceFile(
      "handler.ts",
      `import { setting } from "./settings.js";
      export const url = setting("DATABASE_URL");`,
    );
    const reads = configReadEffectsOf(recognizeWithStore(handler));
    expect(reads.map((read) => read.interaction.name)).toEqual([
      "DATABASE_URL",
    ]);
  });

  it("reads a name kept in a constant another module exports", () => {
    const project = createTestProject();
    project.createSourceFile(
      "env.ts",
      `export function requireEnv(key: string): string {
        return process.env[key] ?? "";
      }`,
    );
    project.createSourceFile("names.ts", `export const TABLE = "TABLE_NAME";`);
    const handler = project.createSourceFile(
      "handler.ts",
      `import { requireEnv } from "./env.js";
      import { TABLE } from "./names.js";
      export const table = requireEnv(TABLE);`,
    );
    const reads = configReadEffectsOf(recognizeWithStore(handler));
    expect(reads.map((read) => read.interaction.name)).toEqual(["TABLE_NAME"]);
  });

  it.each<[string, Record<string, string>]>([
    [
      "an import",
      {
        "handler.ts": `import { setting as read } from "./env.js";
          export const region = read("REGION");`,
      },
    ],
    [
      "a name taken out of the module",
      {
        "handler.ts": `import * as env from "./env.js";
          const { setting: read } = env;
          export const region = read("REGION");`,
      },
    ],
    [
      "a constant",
      {
        "handler.ts": `import * as env from "./env.js";
          const read = env.setting;
          export const region = read("REGION");`,
      },
    ],
    [
      "a second file's export",
      {
        "settings.ts": `export { setting as read } from "./env.js";`,
        "handler.ts": `import { read } from "./settings.js";
          export const region = read("REGION");`,
      },
    ],
    [
      "a constant that a second file exports",
      {
        "settings.ts": `import { setting } from "./env.js";
          export const read = setting;`,
        "handler.ts": `import { read } from "./settings.js";
          export const region = read("REGION");`,
      },
    ],
    [
      "a property of an object",
      {
        "settings.ts": `import { setting } from "./env.js";
          export const settings = { read: setting };`,
        "handler.ts": `import { settings } from "./settings.js";
          export const region = settings.read("REGION");`,
      },
    ],
    [
      "a parameter it is passed as",
      {
        "settings.ts": `export function regional(read: (name: string) => string) {
          return read("REGION");
        }`,
        "handler.ts": `import { setting } from "./env.js";
          import { regional } from "./settings.js";
          export const region = regional(setting);`,
      },
    ],
  ])("follows a helper called under the name of %s", (_, files) => {
    const project = createTestProject();
    project.createSourceFile(
      "env.ts",
      `export function setting(name: string): string {
        return process.env[name] ?? "";
      }`,
    );
    const created = Object.entries(files).map(([name, text]) =>
      project.createSourceFile(name, text),
    );
    const store = storeOver(project);
    const reads = created.flatMap((file) =>
      configReadEffectsOf(recognizeWith(envRecognizers(), file, store)),
    );
    expect(reads.map((read) => read.interaction.name)).toEqual(["REGION"]);
  });

  it.each([
    [
      "bind",
      `const region = setting.bind(null, "REGION");
      export const value = region();`,
    ],
    ["call", `export const value = setting.call(null, "REGION");`],
    ["apply", `export const value = setting.apply(null, ["REGION"]);`],
  ])(
    "says that it can't tell which argument %s passes as the name",
    (_, use) => {
      const project = createTestProject();
      project.createSourceFile(
        "env.ts",
        `export function setting(name: string): string {
          return process.env[name] ?? "";
        }`,
      );
      const handler = project.createSourceFile(
        "handler.ts",
        `import { setting } from "./env.js";
        ${use}`,
      );
      const reads = allConfigReadsOf(recognizeWithStore(handler));
      expect(reads.map((read) => [read.interaction.name, read.unread])).toEqual(
        [[null, "boundArguments"]],
      );
    },
  );

  it("reads a helper a file keeps to itself and exports nothing of", () => {
    const project = createTestProject();
    // A test file states no facts, since extraction reaches what a file
    // exports, so the rules have nothing to say about `envInt`.
    const knobs = project.createSourceFile(
      "knobs.test.ts",
      `const envInt = (name: string, fallback: number): number => {
        const raw = process.env[name];
        return raw === undefined ? fallback : Number.parseInt(raw, 10);
      };
      const runs = envInt("FUZZ_RUNS", 60);`,
    );
    const reads = configReadEffectsOf(recognizeWithStore(knobs));
    expect(reads.map((read) => read.interaction.name)).toEqual(["FUZZ_RUNS"]);
  });

  it("follows the chain from a store that has read none of it yet", () => {
    const project = createTestProject();
    project.createSourceFile(
      "env.ts",
      `export function requireEnv(key: string): string {
        return process.env[key] ?? "";
      }`,
    );
    project.createSourceFile(
      "settings.ts",
      `import { requireEnv } from "./env.js";
      export function setting(name: string): string {
        return requireEnv(name);
      }`,
    );
    const handler = project.createSourceFile(
      "handler.ts",
      `import { setting } from "./settings.js";
      export const url = setting("DATABASE_URL");`,
    );
    // The reader meets `setting("DATABASE_URL")` before anything has
    // read `settings.ts` or `env.ts`, and gets the same answer.
    const store = ResolutionStore.forPacks([nodeRuntimePack()]);
    const reads = configReadEffectsOf(
      recognizeWith(envRecognizers(), handler, store),
    );
    expect(reads.map((read) => read.interaction.name)).toEqual([
      "DATABASE_URL",
    ]);
  });

  it("finds a forwarder that imports the helper through a barrel", () => {
    const project = createTestProject();
    project.createSourceFile(
      "config/env.ts",
      `export function requireEnv(key: string): string {
        return process.env[key] ?? "";
      }`,
    );
    project.createSourceFile(
      "config/index.ts",
      `export { requireEnv } from "./env.js";`,
    );
    project.createSourceFile(
      "settings.ts",
      `import { requireEnv } from "./config/index.js";
      export function setting(name: string): string {
        return requireEnv(name);
      }`,
    );
    const handler = project.createSourceFile(
      "handler.ts",
      `import { setting } from "./settings.js";
      export const other = String("NOT_A_VARIABLE");
      export const url = setting("DATABASE_URL");`,
    );
    const store = ResolutionStore.forPacks([nodeRuntimePack()]);
    store.notePossibleCallers(
      project.getSourceFiles().filter((one) => !one.isInNodeModules()),
    );
    const reads = configReadEffectsOf(
      recognizeWith(envRecognizers(), handler, store),
    );
    expect(reads.map((read) => read.interaction.name)).toEqual([
      "DATABASE_URL",
    ]);
  });

  it("calls a name defaulted only where every read of it supplies one", () => {
    const project = createTestProject();
    project.createSourceFile(
      "env.ts",
      `export function requireEnv(key: string): string {
        if (process.env[key]) {
          return process.env[key] ?? "";
        }
        return String(process.env[key]);
      }`,
    );
    const handler = project.createSourceFile(
      "handler.ts",
      `import { requireEnv } from "./env.js";
      export const table = requireEnv("TABLE_NAME");`,
    );
    const reads = configReadEffectsOf(recognizeWithStore(handler));
    expect(
      reads.map((read) => [read.interaction.name, read.interaction.defaulted]),
    ).toEqual([["TABLE_NAME", false]]);
  });

  it("calls a name defaulted when the call itself carries the fallback", () => {
    const project = createTestProject();
    project.createSourceFile(
      "env.ts",
      `export function requireEnv(key: string): string | undefined {
        return process.env[key];
      }`,
    );
    const handler = project.createSourceFile(
      "handler.ts",
      `import { requireEnv } from "./env.js";
      export const table = requireEnv("TABLE_NAME") ?? "local";`,
    );
    const reads = configReadEffectsOf(recognizeWithStore(handler));
    expect(
      reads.map((read) => [read.interaction.name, read.interaction.defaulted]),
    ).toEqual([["TABLE_NAME", true]]);
  });

  /** A project whose env helper is what a factory call gave back. */
  function projectWithFactory(): Project {
    const project = createTestProject();
    project.createSourceFile(
      "env.ts",
      `export function makeReader(prefix: string) {
        return (name: string) => process.env[name] ?? prefix;
      }
      export const requireEnv = makeReader("");`,
    );
    return project;
  }

  it("reads a name passed to a helper a factory returned", () => {
    const project = projectWithFactory();
    const handler = project.createSourceFile(
      "handler.ts",
      `import { requireEnv } from "./env.js";
      export const table = requireEnv("TABLE_NAME");`,
    );
    const reads = configReadEffectsOf(recognizeWithStore(handler));
    expect(reads.map((read) => read.interaction.name)).toEqual(["TABLE_NAME"]);
  });

  it("reads a name forwarded through a helper to one a factory returned", () => {
    const project = projectWithFactory();
    project.createSourceFile(
      "settings.ts",
      `import { requireEnv } from "./env.js";
      export function setting(name: string): string {
        return requireEnv(name);
      }`,
    );
    const handler = project.createSourceFile(
      "handler.ts",
      `import { setting } from "./settings.js";
      export const url = setting("DATABASE_URL");`,
    );
    const reads = configReadEffectsOf(recognizeWithStore(handler));
    expect(reads.map((read) => read.interaction.name)).toEqual([
      "DATABASE_URL",
    ]);
  });

  it("says nothing for a helper a bound call gave back", () => {
    const project = createTestProject();
    project.createSourceFile(
      "env.ts",
      `export function readEnv(prefix: string, name: string): string {
        return process.env[name] ?? prefix;
      }
      export const requireEnv = readEnv.bind(null, "");`,
    );
    const handler = project.createSourceFile(
      "handler.ts",
      `import { requireEnv } from "./env.js";
      export const table = requireEnv("TABLE_NAME");`,
    );
    // `.bind` is a hop to `readEnv` itself rather than to what calling
    // it gives back, and it moves every argument one place left, which
    // this reader has no way to undo. See the README.
    expect(configReadEffectsOf(recognizeWithStore(handler))).toEqual([]);
  });

  it("says nothing when the function a factory returned never reads the environment", () => {
    const project = createTestProject();
    project.createSourceFile(
      "env.ts",
      `export function requireEnv(key: string): string {
        return process.env[key] ?? "";
      }
      export function makeLogger(tag: string) {
        return (message: string) => tag + message;
      }
      export const log = makeLogger("app");`,
    );
    const handler = project.createSourceFile(
      "handler.ts",
      `import { log } from "./env.js";
      export const said = log("TABLE_NAME");`,
    );
    expect(configReadEffectsOf(recognizeWithStore(handler))).toEqual([]);
  });

  it("says nothing for a name a helper takes off an options object", () => {
    const project = createTestProject();
    project.createSourceFile(
      "env.ts",
      `export function requireEnv(options: { key: string }): string {
        return process.env[options.key] ?? "";
      }`,
    );
    const handler = project.createSourceFile(
      "handler.ts",
      `import { requireEnv } from "./env.js";
      export const table = requireEnv({ key: "TABLE_NAME" });`,
    );
    expect(configReadEffectsOf(recognizeWithStore(handler))).toEqual([]);
  });

  it("skips an unrelated call in the helper's body on the way to the forwarding one", () => {
    const project = createTestProject();
    project.createSourceFile(
      "env.ts",
      `function inner(key: string): string {
        return process.env[key] ?? "";
      }
      export function getEnv(name: string): string {
        console.log("reading", "config");
        return inner(name);
      }`,
    );
    const handler = project.createSourceFile(
      "handler.ts",
      `import { getEnv } from "./env.js";
      export const queue = getEnv("QUEUE_URL");`,
    );
    const reads = configReadEffectsOf(recognizeWithStore(handler));
    expect(reads.map((read) => read.interaction.name)).toEqual(["QUEUE_URL"]);
  });

  it("follows a forwarding call whose callee is a wrapper factory's result", () => {
    const project = createTestProject();
    project.createSourceFile(
      "env.ts",
      `export function read(key: string): string {
        return process.env[key] ?? "";
      }`,
    );
    project.createSourceFile(
      "wrapFactory.ts",
      `import { read } from "./env.js";
      export function withLogging(fn: (key: string) => string) {
        return (key: string) => fn(key);
      }
      export const loggedRead = withLogging(read);`,
    );
    project.createSourceFile(
      "helpers.ts",
      `import { loggedRead } from "./wrapFactory.js";
      export function getEnv(name: string): string {
        return loggedRead(name);
      }`,
    );
    const handler = project.createSourceFile(
      "handler.ts",
      `import { getEnv } from "./helpers.js";
      export const table = getEnv("TABLE_NAME");`,
    );
    const reads = configReadEffectsOf(recognizeWithStore(handler));
    expect(reads.map((read) => read.interaction.name)).toEqual(["TABLE_NAME"]);
  });

  it("skips an unrelated element access on the way to a direct read", () => {
    const sourceFile = makeProject(`
      const flags = ["a", "b"];
      function requireEnv(name: string): string {
        const first = flags[0];
        return first + (process.env[name] ?? "");
      }
      export const table = requireEnv("TABLE_NAME");
    `);
    const reads = configReadEffectsOf(recognizeWithStore(sourceFile));
    expect(reads.map((read) => read.interaction.name)).toEqual(["TABLE_NAME"]);
  });

  it("reads nothing without a store, since a read is told apart by its facts", () => {
    const sourceFile = makeProject(`
      export const port = process.env.PORT;
      export const table = process.env["TABLE_NAME"];
    `);
    expect(recognizeWithoutStore(sourceFile)).toEqual([]);
  });

  it("does not credit the parameter with a read done by a local that shadows its name", () => {
    const sourceFile = makeProject(`
      function wrap(name: string): string {
        const compute = (): string => {
          const name = "SHADOWED";
          return process.env[name] ?? "";
        };
        return compute();
      }
      export const table = wrap("TABLE_NAME");
    `);
    expect(configReadEffectsOf(recognizeWithStore(sourceFile))).toEqual([]);
  });

  it("stops when a forwarded call lands on a position the callee has no parameter for", () => {
    const sourceFile = makeProject(`
      function read(key: string): string {
        return process.env[key] ?? "";
      }
      function wrap(name: string): string {
        return read(0, name);
      }
      export const table = wrap("TABLE_NAME");
    `);
    expect(configReadEffectsOf(recognizeWithStore(sourceFile))).toEqual([]);
  });

  it("does not follow a parameter handed to a constructor rather than a call", () => {
    const sourceFile = makeProject(`
      class Marker {
        constructor(key: string) {}
      }
      function wrap(name: string): unknown {
        return new Marker(name);
      }
      export const table = wrap("TABLE_NAME");
    `);
    expect(configReadEffectsOf(recognizeWithStore(sourceFile))).toEqual([]);
  });

  it("stops at a callee nothing calling wrap ever supplies", () => {
    const sourceFile = makeProject(`
      function wrap(name: string, fn: (key: string) => string): string {
        return fn(name);
      }
      export const table = wrap("TABLE_NAME");
    `);
    expect(configReadEffectsOf(recognizeWithStore(sourceFile))).toEqual([]);
  });

  it("says nothing about a call whose callee nothing in the run defines", () => {
    const sourceFile = makeProject(`
      declare function requireEnv(name: string): string;
      export const table = requireEnv("TABLE_NAME");
    `);
    expect(configReadEffectsOf(recognizeAll(sourceFile))).toEqual([]);
  });

  it("stops rather than going round two helpers that call each other", () => {
    const sourceFile = makeProject(`
      function first(name: string): string {
        return second(name);
      }
      function second(name: string): string {
        return first(name);
      }
      export const table = first("TABLE_NAME");
    `);
    expect(configReadEffectsOf(recognizeAll(sourceFile))).toEqual([]);
  });

  it("reads a name through a helper closed over an environment it was handed", () => {
    const project = createTestProject();
    project.createSourceFile(
      "reader.ts",
      `export function makeReader(env: NodeJS.ProcessEnv) {
        return (name: string) => env[name];
      }`,
    );
    project.createSourceFile(
      "env.ts",
      `import { makeReader } from "./reader.js";
      export const requireEnv = makeReader(process.env);`,
    );
    const handler = project.createSourceFile(
      "handler.ts",
      `import { requireEnv } from "./env.js";
      export const table = requireEnv("TABLE_NAME");`,
    );
    // The helper's own file never writes `process.env`, so it arrives
    // through the demand of the call that hands it the object.
    const reads = configReadEffectsOf(recognizeWithStore(handler));
    expect(
      reads.map((read) => [read.interaction.name, read.interaction.defaulted]),
    ).toEqual([["TABLE_NAME", false]]);
  });

  it("finds a forwarder of a helper a factory builds, from a store that has read none of it", () => {
    const project = createTestProject();
    project.createSourceFile(
      "reader.ts",
      `export function makeReader(env: NodeJS.ProcessEnv) {
        return (name: string) => env[name];
      }`,
    );
    project.createSourceFile(
      "env.ts",
      `import { makeReader } from "./reader.js";
      export const requireEnv = makeReader(process.env);`,
    );
    project.createSourceFile(
      "settings.ts",
      `import { requireEnv } from "./env.js";
      export function setting(name: string) {
        return requireEnv(name);
      }`,
    );
    const handler = project.createSourceFile(
      "handler.ts",
      `import { setting } from "./settings.js";
      export const table = setting("TABLE_NAME");`,
    );
    const store = ResolutionStore.forPacks([nodeRuntimePack()]);
    store.notePossibleCallers(
      project.getSourceFiles().filter((one) => !one.isInNodeModules()),
    );
    const reads = configReadEffectsOf(
      recognizeWith(envRecognizers(), handler, store),
    );
    expect(reads.map((read) => read.interaction.name)).toEqual(["TABLE_NAME"]);
  });

  it("reads a name off a name declared as the environment object", () => {
    const project = createTestProject();
    project.createSourceFile(
      "env.ts",
      `const env = process.env;
      export function requireEnv(name: string): string {
        return env[name] ?? "";
      }`,
    );
    const handler = project.createSourceFile(
      "handler.ts",
      `import { requireEnv } from "./env.js";
      export const table = requireEnv("TABLE_NAME");`,
    );
    const reads = configReadEffectsOf(recognizeWithStore(handler));
    expect(
      reads.map((read) => [read.interaction.name, read.interaction.defaulted]),
    ).toEqual([["TABLE_NAME", true]]);
  });

  it("follows the environment object through two calls", () => {
    const project = createTestProject();
    project.createSourceFile(
      "reader.ts",
      `export function makeReader(env: NodeJS.ProcessEnv) {
        return (name: string) => env[name];
      }
      export function build(source: NodeJS.ProcessEnv) {
        return makeReader(source);
      }`,
    );
    project.createSourceFile(
      "env.ts",
      `import { build } from "./reader.js";
      export const requireEnv = build(process.env);`,
    );
    const handler = project.createSourceFile(
      "handler.ts",
      `import { requireEnv } from "./env.js";
      export const url = requireEnv("DATABASE_URL");`,
    );
    const reads = configReadEffectsOf(recognizeWithStore(handler));
    expect(reads.map((read) => read.interaction.name)).toEqual([
      "DATABASE_URL",
    ]);
  });

  it("says nothing when the factory is handed a plain object instead", () => {
    const project = createTestProject();
    project.createSourceFile(
      "reader.ts",
      `export function makeReader(source: Record<string, string>) {
        return (name: string) => source[name];
      }`,
    );
    project.createSourceFile(
      "env.ts",
      `import { makeReader } from "./reader.js";
      const settings = { TABLE_NAME: "orders" };
      export const requireEnv = makeReader(settings);`,
    );
    const handler = project.createSourceFile(
      "handler.ts",
      `import { requireEnv } from "./env.js";
      export const table = requireEnv("TABLE_NAME");`,
    );
    expect(configReadEffectsOf(recognizeWithStore(handler))).toEqual([]);
  });
});

/** Every variable a file reads, with whether the program defaults it. */
function readsOf(sourceFile: SourceFile): Array<[string | null, boolean]> {
  return configReadEffectsOf(recognizeWithStore(sourceFile))
    .map((read): [string | null, boolean] => [
      read.interaction.name,
      read.interaction.defaulted === true,
    ])
    .sort((one, other) => (one[0] ?? "").localeCompare(other[0] ?? ""));
}

/** A parse whose environment arrives from a caller two calls above it. */
function twoHopsToTheEnvironment(): Project {
  const project = createTestProject();
  project.createSourceFile(
    "config.ts",
    `import { z } from "zod";
    const Env = z.object({ ORDERS_URL: z.string() });
    export function load(source: Record<string, string>) {
      return Env.parse(source);
    }`,
  );
  project.createSourceFile(
    "middle.ts",
    `import { load } from "./config.js";
    export function loadFrom(source: Record<string, string>) {
      return load(source);
    }`,
  );
  project.createSourceFile(
    "entry.ts",
    `import { loadFrom } from "./middle.js";
    export const config = loadFrom(process.env);`,
  );
  return project;
}

describe("env-var recognizer — a schema parsed against process.env", () => {
  it("reads every key of a zod schema a helper parses its parameter against", () => {
    const file = makeProject(`
      import { z } from "zod";
      const Env = z.object({
        PORT: z.coerce.number().int().positive().default(8080),
        LOG_LEVEL: z.enum(["debug", "info"]).default("info"),
        ACCOUNTS_TABLE: z.string().optional(),
        ORDERS_URL: z.string(),
      });
      export function loadConfig(env = process.env) {
        return Env.parse(env);
      }
    `);
    expect(readsOf(file)).toEqual([
      ["ACCOUNTS_TABLE", true],
      ["LOG_LEVEL", true],
      ["ORDERS_URL", false],
      ["PORT", true],
    ]);
  });

  it("reads a schema written out at the parse call", () => {
    const file = makeProject(`
      import { z } from "zod";
      export const config = z
        .object({ ORDERS_URL: z.string() })
        .parse(process.env);
    `);
    expect(readsOf(file)).toEqual([["ORDERS_URL", false]]);
  });

  it("reads a schema through the refinements chained onto it", () => {
    const file = makeProject(`
      import { z } from "zod";
      const Env = z.object({ ORDERS_URL: z.string() }).strict();
      export const config = Env.safeParse(process.env);
    `);
    expect(readsOf(file)).toEqual([["ORDERS_URL", false]]);
  });

  it("reads an envalid schema, with its option object as the default", () => {
    const file = makeProject(`
      import { cleanEnv, port, str } from "envalid";
      export const env = cleanEnv(process.env, {
        PORT: port({ default: 8080 }),
        ACCOUNTS_TABLE: str(),
        REPORT_QUEUE: str({ devDefault: "local" }),
      });
    `);
    expect(readsOf(file)).toEqual([
      ["ACCOUNTS_TABLE", false],
      ["PORT", true],
      ["REPORT_QUEUE", true],
    ]);
  });

  it("reads a t3-env schema out of every audience it declares", () => {
    const file = makeProject(`
      import { createEnv } from "@t3-oss/env-core";
      import { z } from "zod";
      export const env = createEnv({
        server: { ACCOUNTS_TABLE: z.string() },
        shared: { LOG_LEVEL: z.string().optional() },
        runtimeEnv: process.env,
      });
    `);
    expect(readsOf(file)).toEqual([
      ["ACCOUNTS_TABLE", false],
      ["LOG_LEVEL", true],
    ]);
  });

  it("reads a znv schema", () => {
    const file = makeProject(`
      import { parseEnv } from "znv";
      import { z } from "zod";
      export const env = parseEnv(process.env, {
        PORT: z.number().default(8080),
        ORDERS_URL: z.string(),
      });
    `);
    expect(readsOf(file)).toEqual([
      ["ORDERS_URL", false],
      ["PORT", true],
    ]);
  });

  it("reads a valibot schema written inside the parse call", () => {
    const file = makeProject(`
      import * as v from "valibot";
      export const env = v.parse(
        v.object({ ACCOUNTS_TABLE: v.string(), PORT: v.optional(v.string()) }),
        process.env,
      );
    `);
    expect(readsOf(file)).toEqual([
      ["ACCOUNTS_TABLE", false],
      ["PORT", true],
    ]);
  });

  it("reads a valibot schema whose pieces the program imported by name", () => {
    const file = makeProject(`
      import { object, optional, parse, string } from "valibot";
      export const env = parse(
        object({ ACCOUNTS_TABLE: string(), PORT: optional(string()) }),
        process.env,
      );
    `);
    expect(readsOf(file)).toEqual([
      ["ACCOUNTS_TABLE", false],
      ["PORT", true],
    ]);
  });

  it("counts nullish, catch and a union with a literal as defaults", () => {
    const file = makeProject(`
      import { z } from "zod";
      const Env = z.object({
        ACCOUNTS_TABLE: z.string().nullish(),
        ORDERS_URL: z.string().catch("http://localhost"),
        REPORT_QUEUE: z.string().or(z.literal("none")),
        LOG_LEVEL: z.string(),
      });
      export const config = Env.parse(process.env);
    `);
    expect(readsOf(file)).toEqual([
      ["ACCOUNTS_TABLE", true],
      ["LOG_LEVEL", false],
      ["ORDERS_URL", true],
      ["REPORT_QUEUE", true],
    ]);
  });

  it("reads the keys a schema spreads in from another literal", () => {
    const file = makeProject(`
      import { z } from "zod";
      const shared = { LOG_LEVEL: z.string().default("info") };
      const Env = z.object({ ...shared, ORDERS_URL: z.string() });
      export const config = Env.parse(process.env);
    `);
    expect(readsOf(file)).toEqual([
      ["LOG_LEVEL", true],
      ["ORDERS_URL", false],
    ]);
  });

  it("reads a schema parsed against a name bound to process.env", () => {
    const file = makeProject(`
      import { z } from "zod";
      const source = process.env;
      const Env = z.object({ ORDERS_URL: z.string() });
      export const config = Env.parse(source);
    `);
    expect(readsOf(file)).toEqual([["ORDERS_URL", false]]);
  });

  it("says nothing about a schema parsed against anything else", () => {
    const file = makeProject(`
      import { z } from "zod";
      const Body = z.object({ ORDERS_URL: z.string() });
      export function handle(request: { body: unknown }) {
        return Body.parse(request.body);
      }
    `);
    expect(readsOf(file)).toEqual([]);
  });

  it("says nothing about a parse whose parameter no caller fills with the environment", () => {
    const file = makeProject(`
      import { z } from "zod";
      const Env = z.object({ ORDERS_URL: z.string() });
      export function load(source: Record<string, string>) {
        return Env.parse(source);
      }
      export const config = load({ ORDERS_URL: "http://orders" });
    `);
    expect(readsOf(file)).toEqual([]);
  });

  it("reads a schema parsed against a parameter the same file defaults to process.env", () => {
    const project = createTestProject();
    project.createSourceFile(
      "config.ts",
      `import { z } from "zod";
      const Env = z.object({ ORDERS_URL: z.string() });
      export function load(source = process.env) {
        return Env.parse(source);
      }`,
    );
    const entry = project.createSourceFile(
      "entry.ts",
      `import { load } from "./config.js";
      export const config = load();`,
    );
    const inConfig = project.getSourceFileOrThrow("config.ts");
    expect(readsOf(inConfig)).toEqual([["ORDERS_URL", false]]);
    expect(readsOf(entry)).toEqual([["ORDERS_URL", false]]);
  });

  it("reads a parse whose environment only a caller in another file writes", () => {
    const project = createTestProject();
    project.createSourceFile(
      "config.ts",
      `import { z } from "zod";
      const Env = z.object({ ORDERS_URL: z.string() });
      export function load(source: Record<string, string>) {
        return Env.parse(source);
      }`,
    );
    const entry = project.createSourceFile(
      "entry.ts",
      `import { load } from "./config.js";
      export const config = load(process.env);`,
    );
    expect(readsOf(project.getSourceFileOrThrow("config.ts"))).toEqual([
      ["ORDERS_URL", false],
    ]);
    expect(readsOf(entry)).toEqual([["ORDERS_URL", false]]);
  });

  it("reads a parse two hops from the caller that writes the environment", () => {
    const project = twoHopsToTheEnvironment();
    expect(readsOf(project.getSourceFileOrThrow("config.ts"))).toEqual([
      ["ORDERS_URL", false],
    ]);
  });

  it("says nothing at a call whose own callee has no parse, only a call to one", () => {
    const project = twoHopsToTheEnvironment();
    expect(readsOf(project.getSourceFileOrThrow("entry.ts"))).toEqual([]);
  });

  it("reports a config module's schema at the call a handler makes", () => {
    const project = createTestProject();
    project.createSourceFile(
      "config.ts",
      `import { z } from "zod";
      const Env = z.object({
        ACCOUNTS_TABLE: z.string(),
        LOG_LEVEL: z.string().default("info"),
      });
      export function loadConfig(env = process.env) {
        return Env.parse(env);
      }`,
    );
    const handler = project.createSourceFile(
      "handler.ts",
      `import { loadConfig } from "./config.js";
      export async function report() {
        const config = loadConfig();
        return config.ACCOUNTS_TABLE;
      }`,
    );
    expect(readsOf(handler)).toEqual([
      ["ACCOUNTS_TABLE", false],
      ["LOG_LEVEL", true],
    ]);
  });

  it("says nothing about a call to a helper that parses something else", () => {
    const project = createTestProject();
    project.createSourceFile(
      "parse.ts",
      `import { z } from "zod";
      const Body = z.object({ ORDERS_URL: z.string() });
      export function readBody(raw: unknown) {
        return Body.parse(raw);
      }`,
    );
    const handler = project.createSourceFile(
      "handler.ts",
      `import { readBody } from "./parse.js";
      export const body = readBody({});`,
    );
    expect(readsOf(project.getSourceFileOrThrow("parse.ts"))).toEqual([]);
    expect(readsOf(handler)).toEqual([]);
  });

  it("leaves a request-body parse alone in a file that also reads the environment", () => {
    const file = makeProject(`
      import { z } from "zod";
      const Body = z.object({ ORDERS_URL: z.string() });
      export const port = process.env.PORT;
      export function handle(request: { body: unknown }) {
        return Body.parse(request.body);
      }
    `);
    expect(readsOf(file)).toEqual([["PORT", false]]);
  });

  it("says nothing about a parse given no arguments at all", () => {
    const file = makeProject(`
      import { cleanEnv } from "envalid";
      export const port = process.env.PORT;
      export const env = cleanEnv();
    `);
    expect(readsOf(file)).toEqual([["PORT", false]]);
  });

  it("says nothing about a schema parsed against no argument", () => {
    const file = makeProject(`
      import { z } from "zod";
      const Env = z.object({ ACCOUNTS_TABLE: z.string() });
      export const env = Env.parse();
    `);
    expect(readsOf(file)).toEqual([]);
  });

  it("says nothing about a parse given the environment and no schema", () => {
    const file = makeProject(`
      import { cleanEnv } from "envalid";
      export const env = cleanEnv(process.env);
    `);
    expect(readsOf(file)).toEqual([]);
  });

  it("says nothing where the schema argument is not a call at all", () => {
    const file = makeProject(`
      import * as v from "valibot";
      const shape = { ACCOUNTS_TABLE: 1 };
      export const env = v.parse(shape, process.env);
    `);
    expect(readsOf(file)).toEqual([]);
  });

  it("says nothing where the schema is built by something other than an object", () => {
    const file = makeProject(`
      import * as v from "valibot";
      export const env = v.parse(v.string(), process.env);
    `);
    expect(readsOf(file)).toEqual([]);
  });

  it("says nothing where the schema call was given no literal to read", () => {
    const file = makeProject(`
      import { z } from "zod";
      const Env = z.object(buildShape());
      export const config = Env.parse(process.env);
    `);
    expect(readsOf(file)).toEqual([]);
  });

  it("reads a schema key written under a computed name the source settles", () => {
    const file = makeProject(`
      import { z } from "zod";
      const key = "ORDERS_URL";
      const Env = z.object({ [key]: z.string(), ACCOUNTS_TABLE: z.string() });
      export const config = Env.parse(process.env);
    `);
    expect(readsOf(file)).toEqual([
      ["ACCOUNTS_TABLE", false],
      ["ORDERS_URL", false],
    ]);
  });

  it("skips a schema key written under a computed name nothing settles", () => {
    const file = makeProject(`
      import { z } from "zod";
      declare const key: string;
      const Env = z.object({ [key]: z.string(), ACCOUNTS_TABLE: z.string() });
      export const config = Env.parse(process.env);
    `);
    expect(readsOf(file)).toEqual([["ACCOUNTS_TABLE", false]]);
  });

  it("says nothing about a parse against a name that is a function", () => {
    const file = makeProject(`
      import { z } from "zod";
      const Env = z.object({ ORDERS_URL: z.string() });
      export const port = process.env.PORT;
      export function other() {}
      export const config = Env.parse(other);
    `);
    expect(readsOf(file)).toEqual([["PORT", false]]);
  });

  it("says nothing about a parse against a name nothing declares", () => {
    const file = makeProject(`
      import { z } from "zod";
      const Env = z.object({ ORDERS_URL: z.string() });
      export const port = process.env.PORT;
      export const config = Env.parse(nowhereDeclared);
    `);
    expect(readsOf(file)).toEqual([["PORT", false]]);
  });

  it("reads a schema parsed against a parameter a caller in the same file fills", () => {
    const file = makeProject(`
      import { z } from "zod";
      const Env = z.object({ ORDERS_URL: z.string() });
      function load(source: Record<string, string>) {
        return Env.parse(source);
      }
      export const config = load(process.env);
    `);
    expect(readsOf(file)).toEqual([["ORDERS_URL", false]]);
  });

  it("stops rather than going round two helpers that hand each other the same parameter", () => {
    const file = makeProject(`
      import { z } from "zod";
      const Env = z.object({ ORDERS_URL: z.string() });
      function one(source: Record<string, string>) {
        return two(source);
      }
      function two(source: Record<string, string>) {
        return Env.parse(source) ?? one(source);
      }
      export const port = process.env.PORT;
      export const config = one({ ORDERS_URL: "orders" });
    `);
    expect(readsOf(file)).toEqual([["PORT", false]]);
  });
});

describe("env-var recognizer on the import.meta.env Vite and Bun give a program", () => {
  it("reads a dotted, a bracket and a destructured read the way it reads process.env", () => {
    const file = makeProject(`
      export const api = import.meta.env.VITE_API_URL;
      export const bracket = import.meta.env["VITE_BRACKET"] ?? "fallback";
      export const { VITE_X, VITE_Y = "y" } = import.meta.env;
    `);
    const reads = configReadEffectsOf(recognizeAll(file));
    expect(
      reads.map((read) => [
        read.callee,
        read.interaction.name,
        read.interaction.defaulted,
      ]),
    ).toEqual([
      ["import.meta.env.VITE_API_URL", "VITE_API_URL", false],
      ["import.meta.env.VITE_BRACKET", "VITE_BRACKET", true],
      ["import.meta.env.VITE_X", "VITE_X", false],
      ["import.meta.env.VITE_Y", "VITE_Y", true],
    ]);
  });

  it("reports a key Vite sets from the build as a metadata read", () => {
    const file = makeProject(`
      export const mode = import.meta.env.MODE;
      export const { DEV } = import.meta.env;
    `);
    const effects = recognizeAll(file);
    expect(configReadEffectsOf(effects)).toEqual([]);
    expect(
      effects.flatMap((effect) =>
        effect.type === "interaction" &&
        effect.interaction.class === "metadata-read"
          ? [effect.interaction.name]
          : [],
      ),
    ).toEqual(["import.meta.env.MODE", "import.meta.env.DEV"]);
    expect(effects).toHaveLength(2);
  });

  it("follows a literal through a helper that indexes import.meta.env", () => {
    const file = makeProject(`
      function env(name: string): string {
        return import.meta.env[name] ?? "";
      }
      export const api = env("VITE_API_URL");
    `);
    const reads = configReadEffectsOf(recognizeWithStore(file));
    expect(reads.map((read) => [read.callee, read.interaction.name])).toEqual([
      ["import.meta.env.VITE_API_URL", "VITE_API_URL"],
    ]);
  });

  it("records a read with no name for an index nothing settles, as for process.env", () => {
    const file = makeProject(`
      declare const key: string;
      export const value = import.meta.env[key];
    `);
    expect(configReadEffectsOf(recognizeWithStore(file))).toEqual([]);
    expect(namelessReadsOf(recognizeWithStore(file))).toEqual([
      "import.meta.env[key]",
    ]);
  });

  it("reads a schema parsed against import.meta.env, with the callee off that object", () => {
    const file = makeProject(`
      import { z } from "zod";
      export const config = z
        .object({ VITE_API_URL: z.string() })
        .parse(import.meta.env);
    `);
    expect(readsOf(file)).toEqual([["VITE_API_URL", false]]);
    expect(
      configReadEffectsOf(recognizeWithStore(file)).map((read) => read.callee),
    ).toEqual(["import.meta.env.VITE_API_URL"]);
  });
});

describe("env-var recognizer — a schema read the way its declaration reads it", () => {
  it("reads a refinement kept in a name back to the schema it refines", () => {
    const file = makeProject(`
      import { z } from "zod";
      const Base = z.object({ BASE_URL: z.string() });
      const Strict = Base.strict();
      export const config = Strict.parse(process.env);
    `);
    expect(readsOf(file)).toEqual([["BASE_URL", false]]);
  });

  it("reads no default from a call inside a function written in the key", () => {
    const file = makeProject(`
      import { z } from "zod";
      const defaults = { or: (n: number) => n };
      export const config = z
        .object({
          PORT: z.string().transform((value) => Number(value ?? defaults.or(3))),
        })
        .parse(process.env);
    `);
    expect(readsOf(file)).toEqual([["PORT", false]]);
  });

  it("reads no default from a key whose value is itself a function", () => {
    const file = makeProject(`
      import { z } from "zod";
      export const config = z
        .object({ HOOK: () => z.string().default("x") })
        .parse(process.env);
    `);
    expect(readsOf(file)).toEqual([["HOOK", false]]);
  });

  it("reads a builder the source reaches through a quoted name", () => {
    const file = makeProject(`
      import { z } from "zod";
      export const config = z["object"]({ QUOTED: z.string() }).parse(process.env);
    `);
    expect(readsOf(file)).toEqual([["QUOTED", false]]);
  });

  it("reads nothing off a builder the source reaches by a name it works out", () => {
    const file = makeProject(`
      import { z } from "zod";
      declare const builder: "object";
      export const config = z[builder]({ HIDDEN: z.string() }).parse(process.env);
    `);
    expect(readsOf(file)).toEqual([]);
  });

  it("reads nothing when the run has no store to ask", () => {
    const file = makeProject(`
      import { z } from "zod";
      export const config = z.object({ PORT: z.string() }).parse(process.env);
    `);
    const call = file
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .find((one) => one.getText().endsWith(".parse(process.env)"));
    const ctx = accessContextFor(call ?? raise("no parse"), file);
    expect(
      compiledReads(schemaReadMatches({})).map((recognize) =>
        recognize(call, ctx),
      ),
    ).toEqual([null, null, null, null, null]);
  });

  it("reads a library function the file imported under another name", () => {
    const file = makeProject(`
      import { cleanEnv as load, str } from "envalid";
      export const env = load(process.env, { ALIASED_KEY: str({ default: "x" }) });
    `);
    expect(readsOf(file)).toEqual([["ALIASED_KEY", true]]);
  });
});
