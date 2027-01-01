/**
 * Variables that a library, Node or Python reads in a template with
 * several functions, through the pipeline a user runs: extract each
 * language, read the SAM template, then check. Each function has a folder
 * of its own, so these show which function each variable counts for.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { extractPythonProject, findPythonFiles } from "@suss/adapter-python";
import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { SOURCE_SUFFIXES } from "@suss/adapter-typescript/project-files";
import { checkAll } from "@suss/checker";
import { cloudFormationFileToSummaries } from "@suss/contract-cloudformation";
import {
  awsLambdaFramework,
  awsLambdaPython,
  clearTemplateCache,
} from "@suss/framework-aws-lambda";
import { LANGUAGE_READ_ENV_VARS } from "@suss/ir-core";
import { nodeRuntimePack } from "@suss/runtime-node";

import { relativizeSummaryPaths } from "./extract.js";

interface DeclaredFunction {
  folder: string;
  runtime: "nodejs20.x" | "python3.12";
  variables: string[];
}

const TSCONFIG = JSON.stringify({
  compilerOptions: {
    target: "ES2022",
    module: "ES2022",
    moduleResolution: "Bundler",
    strict: true,
    noEmit: true,
  },
  include: ["functions", "shared"],
});

const USES_LOGGER = `
import { Logger } from "@aws-lambda-powertools/logger";
const logger = new Logger();
export const handler = async () => {
  logger.info(process.env.TABLE_NAME ?? "");
};
`;

const USES_SHARED_LOGGER = `
import { logger } from "../../shared/logger";
export const handler = async () => {
  logger.info(process.env.TABLE_NAME ?? "");
};
`;

const SHARED_LOGGER = `
import { Logger } from "@aws-lambda-powertools/logger";
export const logger = new Logger();
`;

const READS_NOTHING = `
export const handler = async () => ({ statusCode: 200 });
`;

const PYTHON_HANDLER = `
import os

def handler(event, context):
    return os.environ["TABLE_NAME"]
`;

const template = (functions: DeclaredFunction[]) => `
Transform: AWS::Serverless-2016-10-31
Resources:
${functions
  .map(
    ({ folder, runtime, variables }) => `
  ${folder}:
    Type: AWS::Serverless::Function
    Properties:
      CodeUri: functions/${folder}/
      Handler: index.handler
      Runtime: ${runtime}
      Environment:
        Variables: { ${variables.map((name) => `${name}: x`).join(", ")} }`,
  )
  .join("\n")}
`;

const projects: string[] = [];

afterEach(() => {
  for (const project of projects.splice(0)) {
    fs.rmSync(project, { recursive: true, force: true });
  }
  clearTemplateCache();
});

interface Checked {
  /** What the check says about variables nothing reads. */
  unused: string[];
  /** Which variables each marker summary says something outside the source reads. */
  markers: unknown[];
}

/** Extract and check a project with these functions and files. */
async function checkProject(
  functions: DeclaredFunction[],
  files: Record<string, string>,
): Promise<Checked> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-runtime-vars-"));
  projects.push(root);
  const written = {
    "template.yaml": template(functions),
    "tsconfig.json": TSCONFIG,
    ...files,
  };
  for (const [relative, text] of Object.entries(written)) {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }

  const node = await createTypeScriptAdapter({
    tsConfigFilePath: path.join(root, "tsconfig.json"),
    frameworks: [awsLambdaFramework(), nodeRuntimePack()],
    cacheDir: null,
  }).extractAll();
  for (const summary of node) {
    relativizeSummaryPaths(summary, root);
  }
  const python = await extractPythonProject({
    files: findPythonFiles(root),
    packs: [awsLambdaPython()],
    roots: [root],
    workspaceRoot: root,
    cacheDir: null,
  });

  const summaries = [
    ...node,
    ...python.summaries,
    ...cloudFormationFileToSummaries(path.join(root, "template.yaml"), {
      projectRoot: root,
    }),
  ];
  return {
    unused: checkAll(summaries)
      .findings.filter((finding) => finding.kind === "boundaryFieldUnused")
      .map((finding) => finding.description),
    markers: summaries.flatMap(
      (summary) => summary.metadata?.libraryEnvReads ?? [],
    ),
  };
}

const POWERTOOLS = expect.objectContaining({
  module: "@aws-lambda-powertools/",
});

describe("variables a library or a language reads in a template's functions", () => {
  it("says nothing when two functions in their own folders use the same library", async () => {
    const variables = ["TABLE_NAME", "NODE_OPTIONS", "POWERTOOLS_SERVICE_NAME"];
    expect(
      await checkProject(
        [
          { folder: "a", runtime: "nodejs20.x", variables },
          { folder: "b", runtime: "nodejs20.x", variables },
        ],
        {
          "functions/a/index.ts": USES_LOGGER,
          "functions/b/index.ts": USES_LOGGER,
        },
      ),
    ).toEqual({ unused: [], markers: [POWERTOOLS] });
  });

  it("says nothing when a file outside the function's folder imports the library", async () => {
    const variables = ["TABLE_NAME", "NODE_OPTIONS", "POWERTOOLS_SERVICE_NAME"];
    expect(
      await checkProject([{ folder: "a", runtime: "nodejs20.x", variables }], {
        "functions/a/index.ts": USES_SHARED_LOGGER,
        "shared/logger.ts": SHARED_LOGGER,
      }),
    ).toEqual({ unused: [], markers: [POWERTOOLS] });
  });

  it("reports Python's variable on a Node function that reads nothing, and not Node's or Lambda's own", async () => {
    const variables = [
      "NODE_OPTIONS",
      "AWS_LAMBDA_EXEC_WRAPPER",
      "PYTHONUNBUFFERED",
    ];
    expect(
      await checkProject(
        [
          { folder: "node", runtime: "nodejs20.x", variables },
          {
            folder: "python",
            runtime: "python3.12",
            variables: ["TABLE_NAME", "PYTHONUNBUFFERED"],
          },
        ],
        {
          "functions/node/index.ts": READS_NOTHING,
          "functions/python/index.py": PYTHON_HANDLER,
        },
      ),
    ).toEqual({
      unused: [
        expect.stringContaining(
          "node declares environment variable PYTHONUNBUFFERED",
        ),
      ],
      markers: [],
    });
  });

  it("has a list for every ending that the TypeScript adapter reads", () => {
    const missing = SOURCE_SUFFIXES.filter(
      (suffix) => !(suffix in LANGUAGE_READ_ENV_VARS),
    );
    expect(missing).toEqual([]);
  });
});
