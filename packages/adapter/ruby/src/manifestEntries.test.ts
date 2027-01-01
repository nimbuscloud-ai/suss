import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { extractRubyProject } from "./project.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { ManifestEntry } from "@suss/extractor";
import type { RubyPack } from "./pack.js";

const FILE = "app.rb";

const SOURCE = [
  "def handler(event:, context:)",
  "  lookup",
  "end",
  "",
  "def lookup",
  '  ENV["TABLE_NAME"]',
  "end",
  "",
  "module Billing",
  "  class Handler",
  "    def self.process(event:, context:)",
  "      nil",
  "    end",
  "  end",
  "end",
  "",
  "class Billing::Handler",
  "end",
  "",
  "class Empty",
  "end",
  "",
].join("\n");

/** The entry the Lambda pack builds for a `Handler`: a class method is a member of its class's constant path. */
function entry(name: string, withMetadata: boolean): ManifestEntry {
  const dot = name.lastIndexOf(".");
  const at: Pick<ManifestEntry, "path" | "member"> =
    dot === -1
      ? { path: [name] }
      : {
          path: name.slice(0, dot).split("::"),
          member: { name: name.slice(dot + 1), singleton: true },
        };
  return {
    ...at,
    units: [
      {
        kind: "handler",
        name: `Fn.${name}`,
        invocationInfo: { deploymentTarget: "lambda", instanceName: "Fn" },
        deployableUnit: { deploymentTarget: "lambda", instanceName: "Fn" },
        ...(withMetadata ? { metadata: { entryTest: { name } } } : {}),
      },
    ],
  };
}

/** Inline rather than the shipped Lambda pack, which depends on this package. */
const entryPack: RubyPack = {
  name: "entry-inline-test-pack",
  protocol: "http",
  discovery: [],
  declaredDiscovery: [
    {
      kind: "handler",
      match: {
        type: "manifest",
        entries: (file) =>
          path.basename(file) === FILE
            ? [
                entry("handler", true),
                entry("Billing::Handler.process", false),
                entry("missing", false),
                entry("Missing.run", false),
                entry("Empty.run", false),
              ]
            : [],
      },
    },
  ],
  runtimeEnvVars: ["AWS_LAMBDA_EXEC_WRAPPER"],
};

let root: string;
let summaries: BehavioralSummary[] = [];

beforeAll(async () => {
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-rb-entry-points-")),
  );
  fs.writeFileSync(path.join(root, FILE), SOURCE);
  ({ summaries } = await extractRubyProject({
    files: [path.join(root, FILE)],
    packs: [entryPack, { name: "no-entries", protocol: "http", discovery: [] }],
    workspaceRoot: root,
    cacheDir: null,
  }));
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const named = (name: string): BehavioralSummary | undefined =>
  summaries.find((summary) => summary.identity.name === name);

describe("a method a deploy manifest points at", () => {
  it("builds the unit on a method at the top of the file, with its deployable unit and metadata", () => {
    const handler = named("Fn.handler");

    expect(handler?.kind).toBe("handler");
    expect(handler?.identity.exportPath).toEqual(["handler"]);
    expect(handler?.identity.deployableUnit).toEqual({
      deploymentTarget: "lambda",
      instanceName: "Fn",
    });
    expect(handler?.metadata?.entryTest).toEqual({ name: "handler" });
  });

  it("starts the call walk, so the method it calls gets a summary", () => {
    expect(named("lookup")).toBeDefined();
  });

  it("finds a class method by its namespaced class, even where the class is opened again", () => {
    const process = named("Fn.Billing::Handler.process");

    expect(process?.identity.exportPath).toEqual([
      "Billing::Handler",
      "process",
    ]);
    expect(process?.metadata?.entryTest).toBeUndefined();
  });

  it("builds nothing for a name the file does not define", () => {
    expect(named("Fn.missing")).toBeUndefined();
    expect(named("Fn.Missing.run")).toBeUndefined();
    expect(named("Fn.Empty.run")).toBeUndefined();
  });

  it("emits runtime env read markers for Ruby and for packs declaring runtimeEnvVars", () => {
    expect(
      named("ruby-env env reads")?.metadata?.libraryEnvReads,
    ).toMatchObject({
      module: "ruby-env",
      names: expect.arrayContaining(["RUBYOPT", "RUBYLIB"]),
    });
    expect(
      named("entry-inline-test-pack env reads")?.metadata?.libraryEnvReads,
    ).toEqual({
      module: "entry-inline-test-pack",
      names: ["AWS_LAMBDA_EXEC_WRAPPER"],
      extensions: [".rb"],
    });
  });
});
