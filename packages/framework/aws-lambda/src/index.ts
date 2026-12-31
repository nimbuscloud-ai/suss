/**
 * Pattern pack for AWS Lambda handlers. The SAM or CloudFormation
 * template declares which routes and events reach a handler, and the
 * code shows what the handler returns. The pack extracts the code side
 * and gives each route unit the same `(method, normalizedPath)` binding
 * the declared route has, so the two pair.
 *
 * Handlers are found from the template: each Serverless::Function's
 * `Handler` is resolved back to a source file and an export. A handler
 * that an SQS, Schedule or SNS event reaches becomes a
 * `recognized-not-http` accounting unit, and SQS consumers pair through
 * the message-bus pass in @suss/contract-cloudformation. The README
 * covers response helpers and why the pack has no import gate.
 */

import { z } from "zod";

import { PLATFORM_READ_ENV_VARS } from "@suss/behavioral-ir";
import { compile, declarationsIn, describeDiscovery } from "@suss/recognize";

import { nodeFunctions, typescriptHandlerEntries } from "./discovery.js";
import {
  pythonFunctions,
  pythonHandlerEntries,
  rubyFunctions,
  rubyHandlerEntries,
} from "./entryPoints.js";
import { invokeDeclarations } from "./invokes.js";
import { templatesForFiles } from "./templateIndex.js";
import { HTTP_TERMINALS } from "./terminals.js";

import type { PythonPack } from "@suss/adapter-python";
import type { RubyPack } from "@suss/adapter-ruby";
import type {
  DeclaredDiscoveryPattern,
  ManifestMatch,
  PatternPack,
} from "@suss/extractor";
import type { PackDeclaration } from "@suss/ir-core";

export {
  METADATA_NAMESPACE,
  typescriptHandlerEntries,
} from "./discovery.js";
export { pythonHandlerEntries, rubyHandlerEntries } from "./entryPoints.js";
export { clearTemplateCache } from "./templateIndex.js";

/**
 * What the extraction cache keys this pack's results on. Bump it on any
 * change to the units it finds or what it reads into them.
 */
const VERSION = "4";

/** The handlers the template points at in each file, found by the path the `Handler` spells, and all the functions it deploys in the language. */
function handlers(
  entries: ManifestMatch["entries"],
  functions: NonNullable<ManifestMatch["functions"]>,
): DeclaredDiscoveryPattern {
  return { kind: "handler", match: { type: "manifest", entries, functions } };
}

/**
 * The pack reads everything from the template or the code, so it takes
 * no options and the CLI refuses any key in a config file.
 */
export const optionsSchema = z.object({}).strict();

export type AwsLambdaPackOptions = z.infer<typeof optionsSchema>;

export function awsLambdaFramework(
  _options: AwsLambdaPackOptions = {},
): PatternPack {
  const invokes = invokeDeclarations();
  const found = handlers(typescriptHandlerEntries, nodeFunctions);
  return {
    name: "aws-lambda",
    version: VERSION,
    protocol: "http",
    // The adapter cannot read Sentry's wrapper inside the library, so the
    // pack declares that the handler is argument 0. A wrapper written in
    // the project needs no entry, because the adapter reads its body.
    transparentWrappers: [
      { module: "@sentry/aws-serverless", name: "wrapHandler", argument: 0 },
    ],
    languages: ["typescript", "javascript"],

    // The routing is in the template, so the one pattern asks it which
    // handlers are in each file. It has no import gate; see below.
    discovery: [{ ...found, requiresImport: [] }],

    // Discovery reads the templates, so they go into the cache key and an
    // edited template makes the next run read the project again.
    discoveryInputs: templatesForFiles,

    // No import gate: a JavaScript handler imports nothing from
    // `aws-lambda`, so the template acts as the gate. See the README.

    // A unit that is not HTTP gets a longer list from its unit spec in
    // place of this one.
    terminals: HTTP_TERMINALS,

    inputMapping: {
      type: "positionalParams",
      params: [
        { position: 0, role: "event" },
        { position: 1, role: "context" },
      ],
    },

    // A proxy integration passes the handler API Gateway's event, with the
    // body as a string the handler parses. A read of the body records that
    // the handler took all of it, with no field name.
    requestSpelling: {
      headers: { path: ["event", "headers"], saysWhichField: true },
      query: {
        path: ["event", "queryStringParameters"],
        saysWhichField: true,
      },
      params: { path: ["event", "pathParameters"], saysWhichField: true },
      body: { path: ["event", "body"], saysWhichField: false },
    },
    // A REST API event has it at the top, and an HTTP API event below `http`.
    requestMethod: [
      ["event", "httpMethod"],
      ["event", "requestContext", "httpMethod"],
      ["event", "requestContext", "http", "method"],
    ],
    // `rawPath` and `requestContext.path` can start with the stage.
    requestRoute: {
      key: [
        ["event", "routeKey"],
        ["event", "requestContext", "routeKey"],
      ],
      template: [
        ["event", "resource"],
        ["event", "requestContext", "resourcePath"],
      ],
      path: [
        ["event", "path"],
        ["event", "rawPath"],
        ["event", "requestContext", "path"],
        ["event", "requestContext", "http", "path"],
      ],
    },

    // Powertools reads these variables from inside node_modules, where no
    // walk over the project goes, so without this entry they look unread.
    libraryEnvVars: [
      {
        module: "@aws-lambda-powertools/",
        prefixes: ["POWERTOOLS_"],
      },
    ],
    runtimeEnvVars: PLATFORM_READ_ENV_VARS.lambda,

    // A pack-level `requiresImport` would gate the handler pattern too.
    // Each declaration already checks which SDK its command class came from.
    invocationRecognizers: invokes.map((match) =>
      compile(match.declared, "@suss/framework-aws-lambda"),
    ),
    declarations: {
      declarations: [
        ...declarationsIn(invokes).declarations,
        describeDiscovery(found),
      ],
    },
  };
}

export const declares: PackDeclaration = {
  kind: "framework",
  package: "@suss/framework-aws-lambda",
  sides: [
    { semantics: "rest", role: "provider" },
    { semantics: "graphql-resolver", role: "provider" },
    { semantics: "message-bus", role: "consumer" },
    { semantics: "unit-invocation", role: "provider" },
    { semantics: "unit-invocation", role: "consumer" },
  ],
  dependencies: [{ ecosystem: "npm", name: "@types/aws-lambda" }],
  // A function that other code invokes exports a handler too, so the file
  // has to read a request or build a response as well.
  servesWhen:
    /^(?=[\s\S]*\b(?:exports\.|export\s+(?:async\s+)?(?:const|function)\s+)\w*[hH]andler\b)[\s\S]*(?:\b(?:statusCode|httpMethod|rawPath|routeKey|pathParameters|queryStringParameters)\b|\bevent\.(?:body|headers|path)\b)/,
  reads:
    "AWS Lambda HTTP handlers, paired with the routes a SAM template or serverless.yml declares.",
};

/**
 * Python handlers. The template is the gate here too, so the pack reads
 * no import and declares no dependency.
 */
export function awsLambdaPython(): PythonPack {
  return {
    name: "aws-lambda-python",
    version: VERSION,
    protocol: "http",
    discovery: [],
    declaredDiscovery: [handlers(pythonHandlerEntries, pythonFunctions)],
    discoveryInputs: templatesForFiles,
    // Powertools reads these from its own installed package.
    libraryEnvVars: [
      { module: "aws_lambda_powertools", prefixes: ["POWERTOOLS_"] },
    ],
    runtimeEnvVars: PLATFORM_READ_ENV_VARS.lambda,
  };
}

export const declaresPython: PackDeclaration = {
  kind: "framework",
  package: "@suss/framework-aws-lambda",
  sides: [
    { semantics: "graphql-resolver", role: "provider" },
    { semantics: "message-bus", role: "consumer" },
    { semantics: "unit-invocation", role: "provider" },
  ],
  dependencies: [],
  reads:
    "AWS Lambda handlers written in Python, found from the Handler a SAM template or serverless.yml gives each function.",
};

/** Ruby handlers, found the same way as Python ones. */
export function awsLambdaRuby(): RubyPack {
  return {
    name: "aws-lambda-ruby",
    version: VERSION,
    protocol: "http",
    discovery: [],
    declaredDiscovery: [handlers(rubyHandlerEntries, rubyFunctions)],
    discoveryInputs: templatesForFiles,
    runtimeEnvVars: PLATFORM_READ_ENV_VARS.lambda,
  };
}

export const declaresRuby: PackDeclaration = {
  kind: "framework",
  package: "@suss/framework-aws-lambda",
  sides: [
    { semantics: "graphql-resolver", role: "provider" },
    { semantics: "message-bus", role: "consumer" },
    { semantics: "unit-invocation", role: "provider" },
  ],
  dependencies: [],
  reads:
    "AWS Lambda handlers written in Ruby, found from the Handler a SAM template or serverless.yml gives each function, including a class method written `file.Module::Class.method`.",
};

export default awsLambdaFramework;
