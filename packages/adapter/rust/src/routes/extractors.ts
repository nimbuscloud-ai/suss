/**
 * What a handler's parameters take from the request, and what the
 * library sends when the request doesn't have it:
 *
 *     async fn create(Path(shop): Path<u32>, Json(order): Json<NewOrder>) -> StatusCode
 *
 * axum sends a 400 when the path's part isn't a number and a 422 when the
 * body isn't a `NewOrder`, and the handler doesn't run in either case.
 * An extractor inside an `Option` or a `Result` hands the failure to the
 * handler, which then runs.
 */

import { valuesIn } from "../facts/values.js";
import { firstLineOf, lastLineOf } from "../paths/syntax.js";
import { importedPathsOf } from "../responses/conversions.js";
import { isText } from "../responses/types.js";

import type { Database } from "@suss/datalog";
import type { RawBranch, RawParameter } from "@suss/extractor";
import type { RustNode } from "../parser.js";
import type { LibraryPaths } from "../values/responses.js";

/** A type a library fills from the request when it is a handler's parameter. */
export interface RustExtractor {
  readonly paths: LibraryPaths;
  /** The part of the request it takes, by the role a summary gives it. */
  readonly role: string;
  /** What the library sends when the request doesn't match the type inside, `u32` for `Path<u32>`. */
  readonly refuses?: {
    readonly status: number;
    /** The status for a request with one of these methods, where it isn't `status`. */
    readonly others?: Readonly<Record<string, number>>;
    /** What didn't match, as the condition of the branch. */
    readonly when: string;
    /** Set when text inside never fails, as a path's part doesn't. */
    readonly takesText?: true;
  };
}

/** One parameter with the extractor its type is, or null for state and anything else the library fills in. */
export interface ExtractedParameter {
  readonly node: RustNode;
  readonly pattern: RustNode | null;
  readonly type: RustNode | null;
  readonly extractor: RustExtractor | null;
  /** Whether a request it can't fill it from still runs the handler. */
  readonly optional: boolean;
}

/** The types that hand a failure to the handler instead of the library's own response. */
const TAKES_FAILURE: ReadonlySet<string> = new Set(["Option", "Result"]);

function argumentsOf(type: RustNode | null): readonly RustNode[] {
  return valuesIn(type?.childForFieldName("type_arguments") ?? null).filter(
    (argument) => argument.type !== "lifetime",
  );
}

/** The parameters of a function or a closure, `self` left out. */
export function parametersOf(fn: RustNode): RustNode[] {
  return valuesIn(fn.childForFieldName("parameters")).filter(
    (one) => one.type !== "self_parameter" && one.type !== "attribute_item",
  );
}

export function extractedParameters(
  fn: RustNode,
  extractors: readonly RustExtractor[],
  db: Database,
): ExtractedParameter[] {
  return parametersOf(fn).map((node) => {
    const written = node.childForFieldName("type");
    const outer = written?.childForFieldName("type")?.text ?? "";
    const optional = written !== null && TAKES_FAILURE.has(outer);
    const type = optional ? (argumentsOf(written)[0] ?? null) : written;
    const paths = type === null ? [] : importedPathsOf(type, db);
    return {
      node,
      pattern:
        node.type === "parameter" ? node.childForFieldName("pattern") : node,
      type,
      optional,
      extractor:
        extractors.find((one) =>
          one.paths.some((path) => paths.includes(path)),
        ) ?? null,
    };
  });
}

/** What a pattern such as `Path(id)` or `Path((shop, id))` binds inside the extractor, in order. */
function boundInside(pattern: RustNode | null): readonly RustNode[] {
  if (pattern?.type !== "tuple_struct_pattern") {
    return pattern === null ? [] : [pattern];
  }
  const inside = valuesIn(pattern).filter(
    (child) => child.id !== pattern.childForFieldName("type")?.id,
  );
  const [only] = inside;
  return only?.type === "tuple_pattern" ? valuesIn(only) : inside;
}

/**
 * The parameters as a summary lists them. A `Path((shop, id))` is two,
 * each with the hole of the route's path it takes, by its position.
 */
export function rawParameters(
  extracted: readonly ExtractedParameter[],
  pathHoles: readonly string[],
): RawParameter[] {
  return extracted
    .flatMap(({ node, pattern, type, extractor }) => {
      const bound = boundInside(pattern);
      const takesHoles =
        extractor?.role === "pathParams" && bound.length === pathHoles.length;
      const typeText = type?.text ?? null;
      return (bound.length === 0 ? [node] : bound).map((name, at) => {
        const hole = takesHoles ? pathHoles[at] : undefined;
        return {
          name: name.text,
          typeText,
          role: extractor?.role ?? null,
          ...(hole === undefined ? {} : { field: hole }),
        };
      });
    })
    .map((parameter, position) => ({ ...parameter, position }));
}

/** A branch for each status the library sends before it runs the handler, on a route for `method`. */
export function refusalBranches(
  extracted: readonly ExtractedParameter[],
  method: string | null,
): RawBranch[] {
  return extracted.flatMap(({ node, type, extractor, optional }) => {
    const refuses = extractor?.refuses;
    const inside = argumentsOf(type);
    if (
      extractor === null ||
      refuses === undefined ||
      optional ||
      (refuses.takesText === true && inside.length > 0 && inside.every(isText))
    ) {
      return [];
    }
    const location = { start: firstLineOf(node), end: lastLineOf(node) };
    const value = refuses.others?.[method ?? ""] ?? refuses.status;
    return [
      {
        conditions: [
          {
            sourceText: refuses.when,
            structured: null,
            polarity: "positive",
            source: "earlyThrow",
            testedByFramework: true,
          },
        ],
        terminal: {
          kind: "response",
          statusCode: { type: "literal", value },
          body: null,
          exceptionType: null,
          message: null,
          component: null,
          renderTree: null,
          delegateTarget: null,
          emitEvent: null,
          location,
        },
        effects: [],
        location,
        refusedInputs: [extractor.role],
        isDefault: false,
      },
    ];
  });
}
