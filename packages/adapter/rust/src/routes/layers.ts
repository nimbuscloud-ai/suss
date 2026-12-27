/**
 * The layers that run around a route, each as a wrapper of its unit:
 *
 *     Router::new()
 *         .route("/orders", get(list))
 *         .layer(middleware::from_fn(signed_in))
 *
 * A layer can turn a request away before the handler runs. suss doesn't
 * read what one sends, so each is a wrapper that went unread, and the
 * route has a gap for it. A layer that the pack lists has what the pack
 * says, and one that never sends a response of its own isn't mentioned.
 */

import { libraryOutcomes, referenceWithoutFunction } from "@suss/extractor";
import { spanOfKey } from "@suss/resolution";

import { RETURNS_RECEIVER, rustNodeAt } from "../factSource.js";
import { peeledValue } from "../facts/keys.js";
import { valuesIn } from "../facts/values.js";
import { firstLineOf } from "../paths/syntax.js";
import { importedPathsOf } from "../responses/conversions.js";
import { calledDefinition, writtenNodeOf } from "../values/evaluator.js";
import { isDerived } from "../values/nodes.js";

import type { WrapperReference } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type {
  LibraryWrapper,
  LibraryWrapperReading,
  ValueOps,
} from "@suss/extractor";
import type { LayerWords, RustPack } from "../pack.js";
import type { RustNode } from "../parser.js";

/** How many names suss follows from a layer to the value it was given, and how many builders it reads inside one another. */
const MAX_DEPTH = 8;

/** The longest a layer's name is before suss leaves its arguments out. */
const LONGEST_NAME = 60;

/** How a function's name is written where it's passed. The last argument stays in a long layer, since that's the function in `from_fn_with_state(state, auth)`. */
const NAMES: ReadonlySet<string> = new Set(["identifier", "scoped_identifier"]);

/** The Cargo files don't say which version a build ends up with, and suss doesn't read a layer's arguments. */
const READING: LibraryWrapperReading = {
  runs: () => "unknown",
  argument: () => ({ is: "unread", text: "its arguments" }),
};

/** A layer as the source writes it, with the paths its type may be imported from. */
interface Layer {
  readonly node: RustNode;
  readonly paths: readonly string[];
  /** The builder's method that adds it, `timeout`, for one that isn't a value of its own. */
  readonly link?: string;
}

/** The layers around a route, outermost first, as references for its unit. */
export function layerReferences(
  layers: readonly ValueOps[],
  { layers: words }: RustPack,
  db: Database,
  shownPath: (file: string) => string,
): WrapperReference[] {
  if (words === undefined) {
    return [];
  }
  return layers.flatMap((value) => {
    const site = value.site?.() ?? "";
    const file = spanOfKey(site)?.file;
    const node = rustNodeAt(db, site);
    return file === undefined || node === null
      ? []
      : layersIn(node, words, db).flatMap(
          (layer) => referenceTo(layer, node, shownPath(file), words) ?? [],
        );
  });
}

function referenceTo(
  { node, paths, link }: Layer,
  registered: RustNode,
  file: string,
  words: LayerWords,
): WrapperReference | null {
  const listed = words.listed.filter((one) => isOneOf(one, paths));
  const callee = link ?? nameOf(node);
  return referenceWithoutFunction({
    reference: { file, name: callee, line: firstLineOf(registered) },
    callee,
    kind: words.kind,
    runs: "around",
    outcomes: listed.length === 0 ? null : libraryOutcomes(listed, READING),
  });
}

/** Whether a path is the listed export, or a function of it such as `TraceLayer::new_for_http`. */
function isOneOf(
  { module, name }: LibraryWrapper,
  paths: readonly string[],
): boolean {
  const listed = name === "*" ? `${module}::` : `${module}::${name}::`;
  return paths.some((path) => `${path}::`.startsWith(listed));
}

/** The layer as a person would say it: its source on one line, without long arguments or the calls that configure it. */
function nameOf(node: RustNode): string {
  const text = node.text.replace(/\s+/g, " ");
  if (text.length <= LONGEST_NAME) {
    return text;
  }

  const callee = node.childForFieldName("function");
  if (callee === null) {
    return `${text.slice(0, LONGEST_NAME)}...`;
  }
  if (callee.type === "field_expression") {
    return nameOf(callee.childForFieldName("value") ?? callee);
  }
  const last = valuesIn(node.childForFieldName("arguments")).at(-1);
  const isNamed = last !== undefined && NAMES.has(last.type);
  return `${nameOf(callee)}(...${isNamed ? `, ${last.text}` : ""})`;
}

/** The layers in a value: itself, or each one in a tuple or in a builder such as `ServiceBuilder::new().layer(a).layer(b)`. */
function layersIn(
  written: RustNode,
  words: LayerWords,
  db: Database,
  depth = 0,
): Layer[] {
  const node = peeledValue(written);
  const { start, links } = chainOf(node, db);
  if (depth > MAX_DEPTH) {
    return [{ node, paths: [] }];
  }

  if (start.type === "tuple_expression") {
    return valuesIn(start).flatMap((one) =>
      layersIn(one, words, db, depth + 1),
    );
  }

  const paths = importedPathsOf(
    start.childForFieldName("function") ?? start,
    db,
  );
  const builder = words.builders.find((one) =>
    one.starts.some((path) => paths.includes(path)),
  );
  if (builder === undefined) {
    return [{ node, paths: [...paths, ...returnedPaths(start, db)] }];
  }
  return links.flatMap(({ name, call }) => {
    if (builder.handsOn.includes(name)) {
      return [];
    }
    const [layer] = valuesIn(call.childForFieldName("arguments"));
    return builder.adds.includes(name) && layer !== undefined
      ? layersIn(layer, words, db, depth + 1)
      : [{ node: call, paths: [], link: name }];
  });
}

/** The type that a function of the project says it returns, for `cors()` where `fn cors() -> CorsLayer`. */
function returnedPaths(call: RustNode, db: Database): string[] {
  const called =
    call.type === "call_expression" ? calledDefinition(call, db) : null;
  const type = called?.childForFieldName("return_type") ?? null;
  return type === null ? [] : importedPathsOf(type, db);
}

/** One method call in a chain. */
interface Link {
  readonly name: string;
  readonly call: RustNode;
}

interface Chain {
  readonly start: RustNode;
  readonly links: readonly Link[];
}

/** The value a chain of method calls starts with, and the calls in the order they run. A variable in front of them is followed to the chain it was given. */
function chainOf(node: RustNode, db: Database, names = 0): Chain {
  if (node.type !== "call_expression") {
    const given = names < MAX_DEPTH ? writtenNodeOf(node, db) : null;
    return given === null || isDerived(given)
      ? { start: node, links: [] }
      : chainOf(peeledValue(given), db, names + 1);
  }

  const callee = node.childForFieldName("function");
  const receiver =
    callee?.type === "field_expression"
      ? callee.childForFieldName("value")
      : null;
  if (callee === null || receiver === null) {
    return { start: node, links: [] };
  }

  const before = chainOf(peeledValue(receiver), db, names);
  const name = callee.childForFieldName("field")?.text ?? "";
  return RETURNS_RECEIVER.includes(name)
    ? before
    : { ...before, links: [...before.links, { name, call: node }] };
}
