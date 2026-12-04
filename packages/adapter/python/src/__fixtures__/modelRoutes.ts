/**
 * Extracts a FastAPI project written to a temporary folder, for a test
 * about what a route's request and response read as. The adapter can't
 * depend on the FastAPI pack. A test says which library's models, and
 * which of the route's options, the pack it runs with declares.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { extractPythonProject, findPythonFiles } from "../project.js";
import { fastapiTestRoutes } from "./fastapiPattern.js";

import type { BehavioralSummary, TypeShape } from "@suss/behavioral-ir";
import type { DecoratedFunctionRoute, PythonPack } from "../pack.js";

/** A pack for routes on a FastAPI app, with what a test adds to its pattern. */
export function modelRoutePack(
  added: Partial<DecoratedFunctionRoute> = {},
): PythonPack {
  return {
    name: "fastapi",
    protocol: "http",
    discovery: [
      {
        type: "decoratedFunctionRoute",
        importModule: ["fastapi"],
        routes: fastapiTestRoutes(),
        pathParamSyntax: "braces",
        annotatedClassIsRequestBody: true,
        defaultStatusCode: 200,
        responseModelKeyword: "response_model",
        statusCodeKeyword: "status_code",
        ...added,
      },
    ],
  };
}

export async function handlersOf(
  files: Record<string, string>,
  packs: readonly PythonPack[] = [modelRoutePack()],
): Promise<BehavioralSummary[]> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-routes-"));
  try {
    for (const [name, source] of Object.entries(files)) {
      const full = path.join(dir, name);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, source);
    }
    const { summaries } = await extractPythonProject({
      files: findPythonFiles(dir),
      roots: [dir],
      packs: [...packs],
      workspaceRoot: dir,
      cacheDir: null,
    });
    return summaries.filter((each) => each.kind === "handler");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function handlerNamed(
  handlers: readonly BehavioralSummary[],
  name: string,
): BehavioralSummary {
  const found = handlers.find((each) => each.identity.name === name);
  if (found === undefined) {
    throw new Error(
      `no handler ${name} among ${handlers.map((each) => each.identity.name).join(", ")}`,
    );
  }
  return found;
}

/** The body of the one response the handler sends that has one, with its refs spelled out. */
export function sentBody(handler: BehavioralSummary): TypeShape | null {
  const bodies = handler.transitions.flatMap(({ output }) =>
    output.type === "response" && output.body !== null ? [output.body] : [],
  );
  const [only] = bodies;
  return bodies.length === 1 && only !== undefined
    ? spelledOut(only, handler.definitions ?? {})
    : null;
}

/** A shape with each ref replaced by its definition, and a ref back into itself left as it is. */
export function spelledOut(
  shape: TypeShape,
  definitions: Record<string, TypeShape>,
  within: readonly string[] = [],
): TypeShape {
  const each = (inner: TypeShape) => spelledOut(inner, definitions, within);
  if (shape.type === "ref") {
    const { def } = shape;
    const found = def === undefined ? undefined : definitions[def];
    return def === undefined || found === undefined || within.includes(def)
      ? shape
      : spelledOut(found, definitions, [...within, def]);
  }
  if (shape.type === "record") {
    const properties = Object.entries(shape.properties).map(
      ([key, value]) => [key, each(value)] as const,
    );
    return { ...shape, properties: Object.fromEntries(properties) };
  }
  if (shape.type === "array") {
    return { ...shape, items: each(shape.items) };
  }
  if (shape.type === "dictionary") {
    return { ...shape, values: each(shape.values) };
  }
  return shape.type === "union"
    ? { ...shape, variants: shape.variants.map(each) }
    : shape;
}
