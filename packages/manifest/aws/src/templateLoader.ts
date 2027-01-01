/**
 * Parses a CloudFormation or SAM template file into a plain object,
 * resolving the shorthand YAML tags CFN uses for intrinsics.
 *
 * The contract readers and the code-side handler pairing both load
 * templates through this module, so YAML and JSON parsing and intrinsic
 * tag handling are written once.
 */

import fs from "node:fs";
import path from "node:path";

import YAML, { isMap, isScalar, LineCounter } from "yaml";

import type { CollectionTag } from "yaml";

export interface CloudFormationResource {
  Type?: string;
  Properties?: Record<string, unknown>;
  Metadata?: Record<string, unknown>;
}

export interface CloudFormationTemplate {
  /** CloudFormation transforms (e.g. `AWS::Serverless-2016-10-31` or custom macros). */
  Transform?: string | string[];
  /**
   * SAM `Globals` block. Section keys (`Function`, `Api`, `HttpApi`)
   * contain defaults that individual resources inherit unless they
   * override the property themselves.
   */
  Globals?: Record<string, Record<string, unknown>>;
  Resources?: Record<string, CloudFormationResource>;
}

// ---------------------------------------------------------------------------
// CloudFormation YAML intrinsic tags
// ---------------------------------------------------------------------------

// CloudFormation YAML writes intrinsics as shorthand tags (`!Ref X`,
// `!GetAtt X.Y`) the default `yaml` schema does not know. The tags below
// cover the standard intrinsics, and any other tag keeps its raw value.

/**
 * One tag registration per node kind an intrinsic can be written as.
 *
 * `!If [cond, a, b]` is a sequence and `!Sub ["x", { A: 1 }]` contains a
 * map. With only a scalar registration the value still comes through, but
 * the parser warns once per occurrence, and on a large template those
 * warnings bury the rest of suss's output.
 */
const everyNodeKind = (
  tag: string,
  resolve: (value: unknown) => unknown,
): CollectionTag[] => {
  // A collection tag is handed the parsed node rather than a plain
  // value, so everything goes through `plainly` first and each entry
  // only ever deals with ordinary JavaScript values.
  const forNode = (value: unknown): unknown => resolve(plainly(value));
  return [
    { tag, resolve: forNode },
    { tag, collection: "seq", resolve: forNode },
    { tag, collection: "map", resolve: forNode },
  ] as CollectionTag[];
};

/** A parsed YAML node as ordinary JavaScript. */
const plainly = (value: unknown): unknown =>
  typeof value === "object" &&
  value !== null &&
  "toJSON" in value &&
  typeof (value as { toJSON: unknown }).toJSON === "function"
    ? (value as { toJSON: () => unknown }).toJSON()
    : value;

/**
 * `!GetAtt Table.Arn` and `!GetAtt [Table, Arn]` mean the same thing.
 *
 * Only the first dot separates the logical id from the attribute. The
 * attribute itself can contain dots, which is how a nested stack's
 * outputs are read: `!GetAtt NestedStack.Outputs.QueueUrl` asks for the
 * attribute `Outputs.QueueUrl` on `NestedStack`.
 */
const getAttParts = (value: unknown): string[] => {
  if (Array.isArray(value)) {
    return value.map(String);
  }
  const text = String(value);
  const dot = text.indexOf(".");
  if (dot === -1) {
    return [text];
  }
  return [text.slice(0, dot), text.slice(dot + 1)];
};

export const CLOUDFORMATION_YAML_TAGS = [
  ...everyNodeKind("!Ref", (value) => ({ Ref: value })),
  ...everyNodeKind("!GetAtt", (value) => ({
    "Fn::GetAtt": getAttParts(value),
  })),
  ...[
    "!Sub",
    "!Join",
    "!Select",
    "!Split",
    "!FindInMap",
    "!ImportValue",
    "!Base64",
    "!Cidr",
    "!If",
    "!Not",
    "!And",
    "!Or",
    "!Equals",
  ].flatMap((tag) => everyNodeKind(tag, (value) => value)),
];

/**
 * Load a CloudFormation or SAM template from disk. The format comes from
 * the extension: `.json` parses as JSON, and everything else (including
 * `.yaml`, `.yml`, and `.template`) goes through the YAML parser with the
 * intrinsic tags registered.
 *
 * Throws when the file is missing or the parsed value isn't an object. A
 * malformed manifest is a load-time error rather than an empty result.
 */
export function loadCloudFormationTemplate(
  templatePath: string,
): CloudFormationTemplate {
  return loadCloudFormationDocument(templatePath).template;
}

export interface LoadedTemplate {
  template: CloudFormationTemplate;
  /** The 1-based line each resource's logical id is written on. */
  resourceLines: Map<string, number>;
}

/** `loadCloudFormationTemplate`, plus the line each resource starts on. */
export function loadCloudFormationDocument(
  templatePath: string,
): LoadedTemplate {
  const resolved = path.resolve(templatePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`CloudFormation template not found: ${resolved}`);
  }
  const raw = fs.readFileSync(resolved, "utf-8");
  const ext = path.extname(resolved).toLowerCase();
  const parsed: unknown =
    ext === ".json"
      ? JSON.parse(raw)
      : YAML.parse(raw, { customTags: CLOUDFORMATION_YAML_TAGS });
  if (parsed === null || typeof parsed !== "object") {
    throw new Error(`CloudFormation template is not an object: ${resolved}`);
  }
  return {
    template: parsed as CloudFormationTemplate,
    resourceLines: readResourceLines(raw),
  };
}

/**
 * The line each key under `Resources` is written on, or under another
 * section, such as the `functions` of a serverless.yml. JSON is valid YAML,
 * so one reader covers both formats. A text that does not parse gives
 * an empty map, and its summaries keep line 1.
 */
export function readResourceLines(
  raw: string,
  section = "Resources",
): Map<string, number> {
  const lines = new Map<string, number>();
  const lineCounter = new LineCounter();
  const document = YAML.parseDocument(raw, {
    customTags: CLOUDFORMATION_YAML_TAGS,
    lineCounter,
  });
  const resources = document.get(section, true);
  if (!isMap(resources)) {
    return lines;
  }
  for (const item of resources.items) {
    const key = item.key;
    if (!isScalar(key) || key.range === undefined || key.range === null) {
      continue;
    }
    lines.set(String(key.value), lineCounter.linePos(key.range[0]).line);
  }

  return lines;
}

/**
 * CloudFormation references come out of the parser in four forms:
 *   - { Ref: "LogicalId" }
 *   - { "Fn::GetAtt": ["LogicalId", "Attr"] }
 *   - { "Fn::GetAtt": "LogicalId.Attr" }, the full-form spelling of the
 *     `!GetAtt` short form, which templates written by hand still use
 *   - the bare logical id when the parser doesn't recognise the YAML tag
 *
 * Every CloudFormation property that points at another resource accepts
 * all four, so anything reading such a property should go through here
 * instead of matching a single form.
 */
export function refTarget(value: unknown): string | null {
  if (typeof value === "string") {
    return value;
  }
  if (value === null || typeof value !== "object") {
    return null;
  }
  const obj = value as Record<string, unknown>;
  if (typeof obj.Ref === "string") {
    return obj.Ref;
  }
  const getAtt = obj["Fn::GetAtt"];
  if (Array.isArray(getAtt) && typeof getAtt[0] === "string") {
    return getAtt[0];
  }
  if (typeof getAtt === "string") {
    return getAttParts(getAtt)[0] ?? null;
  }
  return null;
}
