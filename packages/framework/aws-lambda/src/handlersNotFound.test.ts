import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { extractPythonProject, findPythonFiles } from "@suss/adapter-python";
import { extractRubyProject, findRubyFiles } from "@suss/adapter-ruby";
import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { type HandlerNotFound, NOTHING_UNREAD } from "@suss/extractor";

import {
  awsLambdaFramework,
  awsLambdaPython,
  awsLambdaRuby,
  clearTemplateCache,
} from "./index.js";

let root: string;

beforeEach(() => {
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-lambda-missing-")),
  );
  clearTemplateCache();
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  clearTemplateCache();
});

function write(files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
}

/** A SAM template with one function per line, starting at line 3. */
function template(functions: Record<string, string>): string {
  return [
    "Transform: AWS::Serverless-2016-10-31",
    "Resources:",
    ...Object.entries(functions).map(
      ([id, properties]) =>
        `  ${id}: { Type: "AWS::Serverless::Function", Properties: { ${properties} } }`,
    ),
    "",
  ].join("\n");
}

const RUN = {
  nodejs: async (): Promise<HandlerNotFound[]> => {
    let found = NOTHING_UNREAD.handlersNotFound;
    write({
      "tsconfig.json": JSON.stringify({
        compilerOptions: { allowJs: true },
        include: ["src"],
        exclude: ["src/excluded"],
      }),
    });
    await createTypeScriptAdapter({
      tsConfigFilePath: path.join(root, "tsconfig.json"),
      frameworks: [awsLambdaFramework()],
      cacheDir: path.join(root, ".cache"),
      onRunUnread: (unread) => {
        found = unread.handlersNotFound;
      },
    }).extractAll();
    return found;
  },
  python: async (): Promise<HandlerNotFound[]> => {
    const { unread } = await extractPythonProject({
      files: findPythonFiles(root),
      packs: [awsLambdaPython()],
      projectRoot: root,
      cacheDir: path.join(root, ".cache"),
    });
    return unread.handlersNotFound;
  },
  ruby: async (): Promise<HandlerNotFound[]> => {
    const { unread } = await extractRubyProject({
      files: findRubyFiles(root),
      packs: [awsLambdaRuby()],
      projectRoot: root,
      cacheDir: path.join(root, ".cache"),
    });
    return unread.handlersNotFound;
  },
};

const LANGUAGES = [
  ["nodejs", "nodejs20.x", ".js", "exports.handler = async () => ({});\n"],
  ["python", "python3.12", ".py", "def handler(event, context):\n  return 1\n"],
  ["ruby", "ruby3.3", ".rb", "def handler(event:, context:)\n  1\nend\n"],
] as const;

describe.each(LANGUAGES)("a %s template", (language, runtime, ext, code) => {
  const declared = (handler: string, more = ""): string =>
    `Runtime: ${runtime}, Handler: ${handler}${more}`;
  const pack = language === "nodejs" ? "aws-lambda" : `aws-lambda-${language}`;

  it("reports a function its file doesn't have, and a file that isn't there, each at its line", async () => {
    write({
      "template.yaml": template({
        Found: declared("src/found.handler"),
        Renamed: declared(
          "src/found.old",
          ', Events: { Get: { Type: Api, Properties: { Method: get, Path: "/old" } } }',
        ),
        Gone: declared("src/gone.handler"),
      }),
      [`src/found${ext}`]: code,
    });

    const manifest = path.join(root, "template.yaml");
    const deployed = { semantics: "unit-invocation", role: "provider" };
    expect(await RUN[language]()).toEqual([
      {
        pack,
        manifest,
        line: 4,
        written: "src/found.old",
        reason: "noFunction",
        file: path.join(root, `src/found${ext}`),
        // Only the TypeScript pack makes a route of a function.
        sides: [
          language === "nodejs"
            ? {
                semantics: "rest",
                role: "provider",
                request: { methods: ["GET"], path: "/old" },
              }
            : deployed,
        ],
      },
      {
        pack,
        manifest,
        line: 5,
        written: "src/gone.handler",
        reason: "noFile",
        sides: [deployed],
      },
    ]);
  });

  it("leaves out a function in another language, and one whose code isn't in the project", async () => {
    write({
      "template.yaml": template({
        Found: declared("src/found.handler"),
        Go: "Runtime: go1.x, Handler: src/found.main",
        Unstated: "Handler: src/gone.handler",
        Inline: declared("index.handler", ', InlineCode: "x"'),
        Archive: declared("index.handler", ", CodeUri: build/fn.zip"),
        Bucket: declared("index.handler", ", CodeUri: s3://acme/fn"),
        Key: declared("index.handler", ", CodeUri: { Bucket: acme, Key: fn }"),
      }),
      [`src/found${ext}`]: code,
    });

    expect(await RUN[language]()).toEqual([]);
  });

  it("reads a serverless.yml, whose functions have lines of their own", async () => {
    write({
      "serverless.yml": [
        "service: orders",
        `provider: { name: aws, runtime: ${runtime} }`,
        "functions:",
        "  found:",
        "    handler: src/found.handler",
        "  gone:",
        "    handler: src/gone.handler",
        "",
      ].join("\n"),
      [`src/found${ext}`]: code,
    });

    const found = await RUN[language]();
    expect(found.map(({ line, written }) => [line, written])).toEqual([
      [6, "src/gone.handler"],
    ]);
  });

  it("finds a function a nested stack declares, through either template", async () => {
    write({
      "template.yaml": [
        "Resources:",
        "  Orders:",
        "    Type: AWS::Serverless::Application",
        "    Properties: { Location: src/orders/template.yaml }",
        "",
      ].join("\n"),
      "src/orders/template.yaml": template({
        Place: declared("place.handler"),
      }),
      [`src/orders/place${ext}`]: code,
      [`src/top${ext}`]: code,
    });

    expect(await RUN[language]()).toEqual([]);
  });
});

describe("a handler suss didn't open", () => {
  it("says which file the read left out, below the folder it read", async () => {
    write({
      "template.yaml": template({
        Found: "Runtime: nodejs20.x, Handler: src/found.handler",
        Late: "Runtime: nodejs20.x, Handler: src/excluded/late.handler",
      }),
      "src/found.js": "exports.handler = async () => ({});\n",
      "src/excluded/late.js": "exports.handler = async () => ({});\n",
    });

    const found = await RUN.nodejs();
    expect(found.map(({ reason, file }) => [reason, file])).toEqual([
      ["notRead", path.join(root, "src/excluded/late.js")],
    ]);
  });

  it("finds a handler another file passes on", async () => {
    write({
      "template.yaml": template({
        Passed: "Runtime: nodejs20.x, Handler: src/index.handler",
      }),
      "src/index.js": 'module.exports = require("./orders");\n',
      "src/orders.js": "exports.handler = async () => ({ statusCode: 200 });\n",
    });

    expect(await RUN.nodejs()).toEqual([]);
  });
});
