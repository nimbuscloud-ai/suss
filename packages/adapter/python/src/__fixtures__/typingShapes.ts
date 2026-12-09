/**
 * A Python project written to a temporary folder and bound the way a run
 * binds one, with the facts, the evaluator and the imported-definition
 * lookup, so a test can read an annotation in any of its files.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Database } from "@suss/datalog";

import {
  annotationToShape,
  collectedDefinitions,
  createAnnotationContext,
} from "../annotations.js";
import { children, field, isFunction } from "../ast.js";
import { emitValueFacts, nodeId } from "../facts/values.js";
import { emitModuleImportFacts } from "../facts.js";
import { importedDefinitionLookup } from "../importedDefinitions.js";
import { findPythonFiles } from "../index.js";
import { parsePython } from "../parser.js";
import { bindModule } from "../scope.js";
import { bindEvaluator } from "../values/evaluator.js";

import type { TypeShape } from "@suss/behavioral-ir";
import type { BoundPythonFile } from "../boundFiles.js";
import type { PyNode } from "../parser.js";

export interface ReadShape {
  /** What the annotation reads as, with a ref to a project class replaced by its definition. */
  shape: TypeShape;
  /** Every class definition the reading filed, by name. */
  definitions: Record<string, TypeShape>;
}

export interface TypingProject {
  /** Reads the annotation on the first parameter of `probe` in `main.py`. */
  probe(options?: { facts?: boolean }): ReadShape;
}

export async function typingProject(
  files: Record<string, string>,
): Promise<TypingProject> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "typing-shapes-"));
  const db = new Database();
  const bound: BoundPythonFile[] = [];
  const definitions = new Map<string, PyNode>();
  try {
    for (const [name, source] of Object.entries(files)) {
      const full = path.join(dir, name);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, source);
    }
    for (const file of findPythonFiles(dir)) {
      const tree = await parsePython(fs.readFileSync(file, "utf8"));
      const module = bindModule(tree.rootNode);
      emitModuleImportFacts(db, file, module, { roots: [dir] });
      emitValueFacts(db, file, tree.rootNode);
      for (const fn of functionsIn(tree.rootNode)) {
        definitions.set(nodeId(file, fn), fn);
      }
      bound.push({ file, displayPath: file, root: tree.rootNode, module });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  bindEvaluator(db, { files: bound, definitions });
  const lookup = importedDefinitionLookup(db, bound);

  return {
    probe: (options = {}) => {
      const main = bound.find((each) => path.basename(each.file) === "main.py");
      const probe = main === undefined ? undefined : probeFunction(main.root);
      const typeNode = probe === undefined ? null : firstParameterType(probe);
      const scope = main?.module.scopeFor.get(main.root.id);
      if (main === undefined || typeNode === null || scope === undefined) {
        throw new Error("main.py needs a `probe` with an annotated parameter");
      }
      const ctx = createAnnotationContext(
        main.module.scopeFor,
        lookup,
        options.facts === false ? undefined : db,
      );
      const read = annotationToShape(typeNode, scope, ctx);
      const filed = collectedDefinitions(ctx) ?? {};
      const byName = Object.fromEntries(
        Object.entries(filed).map(([key, shape]) => [
          key.split("@")[0] ?? key,
          shape,
        ]),
      );
      const def = read.type === "ref" ? read.def : undefined;
      return {
        shape: def === undefined ? read : (filed[def] ?? read),
        definitions: byName,
      };
    },
  };
}

function functionsIn(node: PyNode): PyNode[] {
  const found = isFunction(node) ? [node] : [];
  return [...found, ...children(node).flatMap(functionsIn)];
}

function probeFunction(root: PyNode): PyNode | undefined {
  return children(root).find(
    (statement) =>
      statement.type === "function_definition" &&
      field(statement, "name")?.text === "probe",
  );
}

function firstParameterType(fn: PyNode): PyNode | null {
  const [first] = children(field(fn, "parameters"));
  return first === undefined ? null : field(first, "type");
}

/** The shape `probe(value: <annotation>)` reads as, in a main.py that starts with `source`. */
export async function shapeOf(
  source: string,
  annotation: string,
  files: Record<string, string> = {},
): Promise<TypeShape> {
  const project = await typingProject({
    ...files,
    "main.py": `${source}\n\ndef probe(value: ${annotation}):\n    pass\n`,
  });
  return project.probe().shape;
}

/** The union of these literals, the way an enum or a `Literal` of them reads. */
export function literals(...values: (string | number | boolean)[]): TypeShape {
  const variants = values.map(
    (value): TypeShape => ({ type: "literal", value }),
  );
  return variants.length === 1
    ? (variants[0] as TypeShape)
    : { type: "union", variants };
}
