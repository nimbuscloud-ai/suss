/**
 * @suss/runtime-node: the pack for what Node.js provides without an
 * import. That covers scheduling calls such as `setTimeout` and
 * `process.nextTick`, the `process` global, and the module globals
 * `__dirname`, `__filename` and `import.meta.url`.
 *
 * The pack discovers no units of its own. These calls can appear in any
 * Node code, so its recognizers run inside the units other packs have
 * already found, such as Express handlers or SQS consumers. The README
 * links the design proposal.
 */

import { z } from "zod";

import { compile, declarationsIn, subUnitsOf } from "@suss/recognize";

import { RECOGNITION } from "./configBinding.js";
import {
  compiledReads,
  ENVIRONMENT_OBJECTS,
  runtimeReadMatches,
} from "./runtimeReads.js";
import { schemaReadMatches } from "./schemaReads.js";
import {
  PROCESS_STREAMS,
  STREAM_WRITE_MATCHES,
  streamWriteRecognizers,
} from "./streamWrites.js";
import { TIMER_MATCHES } from "./timers.js";

import type {
  ArgumentParser,
  PatternPack,
  TerminalPattern,
} from "@suss/extractor";
import type { PackDeclaration } from "@suss/ir-core";

export {
  type NodeResponseOptions,
  nodeContentTypeWrites,
  nodeResponseTerminals,
  nodeStatusWrites,
} from "./nodeResponse.js";
export { runtimeReadMatches } from "./runtimeReads.js";
export { schemaReadMatches } from "./schemaReads.js";
export { streamWriteRecognizers } from "./streamWrites.js";
export { TIMER_MATCHES } from "./timers.js";

// The adapter's extraction cache includes this version in its key, so
// bump it whenever the pack changes which units it finds or which
// effects it emits.
const PACK_VERSION = "0.14.0";

/**
 * Environment variables the Node.js runtime itself reads on startup, from
 * https://nodejs.org/api/cli.html#environment-variables.
 */
export const NODE_RUNTIME_ENV_VARS: readonly string[] = [
  "FORCE_COLOR",
  "NO_COLOR",
  "NODE_COMPILE_CACHE",
  "NODE_DEBUG",
  "NODE_DEBUG_NATIVE",
  "NODE_DISABLE_COLORS",
  "NODE_EXTRA_CA_CERTS",
  "NODE_NO_WARNINGS",
  "NODE_OPTIONS",
  "NODE_PATH",
  "NODE_PENDING_DEPRECATION",
  "NODE_PENDING_PIPE_INSTANCES",
  "NODE_PRESERVE_SYMLINKS",
  "NODE_PRESERVE_SYMLINKS_MAIN",
  "NODE_REDIRECT_WARNINGS",
  "NODE_REPL_EXTERNAL_MODULE",
  "NODE_REPL_HISTORY",
  "NODE_SKIP_PLATFORM_CHECK",
  "NODE_TLS_REJECT_UNAUTHORIZED",
  "NODE_USE_SYSTEM_CA",
  "NODE_V8_COVERAGE",
  "OPENSSL_CONF",
  "SSL_CERT_DIR",
  "SSL_CERT_FILE",
  "TZ",
  "UV_THREADPOOL_SIZE",
];

/**
 * Every timer call writes a timer's name or imports one from Node's
 * timers module, so a file whose text has neither asks the store nothing
 * about its calls.
 */
const TIMERS_WRITTEN = { onlyWhereWritten: true };

/** The timers, as the hooks the adapter calls on every call. */
const timerRecognizers = TIMER_MATCHES.map((match) =>
  compile(match.declared, RECOGNITION, TIMERS_WRITTEN),
);

/**
 * The options in a `-f node=config.json` file. The CLI checks the file
 * against this schema before the pack factory runs.
 */
export const optionsSchema = z
  .object({
    /**
     * The kind of deployment that runtime-config reads such as
     * `process.env.X` belong to. Left off the binding unless a run sets it.
     */
    deploymentTarget: z
      .enum(["lambda", "ecs-task", "container", "k8s-deployment"])
      .optional(),
    /**
     * The deployed instance the reads belong to. Left off the binding
     * unless a run sets it.
     */
    instanceName: z.string().optional(),
  })
  .strict();

export type NodeRuntimePackOptions = z.infer<typeof optionsSchema>;

/**
 * `process.exit(n)` ends the process wherever it is written, so every
 * unit is read with it, and a call with no code exits 0.
 */
const PROCESS_EXIT: TerminalPattern = {
  kind: "exit",
  inEveryUnit: true,
  match: { type: "functionCall", functionName: "process.exit" },
  extraction: {
    statusCode: { from: "argument", position: 0 },
    defaultStatusCode: 0,
  },
};

/** Node's own flag parser, imported with or without the `node:` prefix. */
const PARSE_ARGS: ArgumentParser[] = ["node:util", "util"].map((module) => ({
  module,
  name: "parseArgs",
  argument: 0,
  argsKey: "args",
  optionsKey: "options",
}));

export function nodeRuntimePack(
  options: NodeRuntimePackOptions = {},
): PatternPack {
  const deployment = {
    ...(options.deploymentTarget !== undefined
      ? { deploymentTarget: options.deploymentTarget }
      : {}),
    ...(options.instanceName !== undefined
      ? { instanceName: options.instanceName }
      : {}),
  };
  const reads = runtimeReadMatches(deployment);
  const schemas = schemaReadMatches(deployment);
  return {
    name: "node",
    version: PACK_VERSION,
    protocol: "in-process",
    languages: ["typescript", "javascript"],
    discovery: [],
    terminals: [PROCESS_EXIT],
    exitCodeWrites: ["process.exitCode"],
    argumentParsers: PARSE_ARGS,
    inputMapping: { type: "positionalParams", params: [] },
    invocationRecognizers: [...timerRecognizers, ...streamWriteRecognizers],
    environmentObjects: [...ENVIRONMENT_OBJECTS],
    runtimeEnvVars: NODE_RUNTIME_ENV_VARS,
    streamObjects: PROCESS_STREAMS,
    declarations: declarationsIn([
      ...TIMER_MATCHES,
      ...STREAM_WRITE_MATCHES,
      ...reads.environment,
      ...schemas,
      ...reads.rest,
    ]),
    accessRecognizers: [
      // A call whose own callee parses a schema has its keys recorded
      // after the reads it makes through a helper.
      ...compiledReads(reads.environment),
      ...compiledReads(schemas),
      ...compiledReads(reads.rest),
    ],
    subUnits: subUnitsOf(TIMER_MATCHES, TIMERS_WRITTEN),
  };
}

/** What this pack reads, and what a project has to be using for it to. */
export const declares: PackDeclaration = {
  kind: "effects",
  package: "@suss/runtime-node",
  sides: [{ semantics: "runtime-config", role: "consumer" }],
  dependencies: [],
  shippedWith: "typescript",
  reads:
    "Node.js runtime primitives, scheduling and the \`process\` surface, each recorded as an interaction effect. A \`process.env.X\` or \`import.meta.env.X\` read, or a key of a schema parsed against either, becomes a config-read interaction. A module-loading global becomes a metadata-read interaction. A \`console\` call or a write to \`process.stdout\` or \`process.stderr\` becomes a stream-write interaction on the stream it goes to.",
};

export default nodeRuntimePack;
