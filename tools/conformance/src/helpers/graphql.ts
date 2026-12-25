/**
 * GraphQL client helper forms (`@apollo/client` in TypeScript). Python (`gql`)
 * and Ruby (`graphql-client`) are omitted because suss has no GraphQL client
 * pack for them yet.
 */

import { Kind, parse } from "graphql";

import { sortedSet } from "../rows.js";
import { normalizeUnitName } from "./shared.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { SelectionSetNode } from "graphql";
import type {
  ExpectedAccess,
  ExtractedAccess,
  HelperCaseSpec,
  HelperKindSpec,
} from "./shared.js";

export const GRAPHQL_RECORD_PORT = 18768;

export interface RecordedGraphqlOperation {
  readonly caller: string;
  readonly operationType: "query" | "mutation" | "subscription";
  readonly operationName: string;
  readonly fields: readonly string[];
  readonly variables?: readonly string[];
  readonly unknown?: true;
  readonly mayBeUnread?: true;
}

export const GRAPHQL_HELPER_CASES: readonly HelperCaseSpec[] = [
  {
    name: "plain-param",
    description: "Helper takes a GraphQL document parameter.",
    helpers: ["runQuery"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "default-param",
    description:
      "Helper document parameter has a default that one caller omits.",
    helpers: ["runQuery"],
    invocations: [{ caller: "defaultOrder" }, { caller: "users" }],
  },
  {
    name: "object-param",
    description: "Helper reads the GraphQL document from an options object.",
    helpers: ["runQuery"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "class-method",
    description: "Helper is a method on a GraphQL API client class.",
    helpers: ["runQuery"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "chained-helpers",
    description: "Two helpers in a row forwarding a GraphQL document.",
    helpers: ["sendQuery", "executeQuery"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "imported-helper",
    description: "GraphQL helper is defined in another file and imported.",
    helpers: ["runQuery"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "operation-kind-param",
    description: "Helper chooses query vs mutation from a parameter.",
    helpers: ["runOp"],
    invocations: [{ caller: "loadOrder" }, { caller: "createOrder" }],
  },
  {
    name: "variables-param",
    description: "Helper forwards both document and variables object.",
    helpers: ["runQuery"],
    invocations: [
      { caller: "orders", recordVariables: true },
      { caller: "users", recordVariables: true },
    ],
  },
  {
    name: "unknown-arg",
    description:
      "One caller passes an unknown document while another passes a literal.",
    helpers: ["runQuery"],
    invocations: [
      { caller: "orders" },
      { caller: "dynamicQuery", runtimeDocArg: true, unknown: true },
    ],
  },
  {
    name: "reassigned-param",
    description: "Helper reassigns its document parameter before querying.",
    helpers: ["runQuery"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "conditional-param",
    description:
      "Caller picks one of two documents in a conditional expression.",
    helpers: ["runQuery"],
    invocations: [
      { caller: "loadItem", args: [true] },
      { caller: "loadItem", args: [false] },
    ],
  },
  {
    name: "dict-caller",
    description:
      "One caller looks up the GraphQL helper in a map by a key it is given.",
    helpers: ["runQuery"],
    otherCallers: true,
    invocations: [
      { caller: "orders" },
      { caller: "users", args: ["runQuery"], mayBeUnread: true },
    ],
  },
  {
    name: "library-caller",
    description: "One caller hands the GraphQL helper to Promise.then.",
    helpers: ["runQuery"],
    otherCallers: true,
    invocations: [{ caller: "orders" }, { caller: "users", mayBeUnread: true }],
  },
  {
    name: "spread-caller",
    description: "One caller spreads a tuple into the GraphQL helper.",
    helpers: ["runQuery"],
    otherCallers: true,
    invocations: [{ caller: "orders" }, { caller: "users", mayBeUnread: true }],
  },
  {
    name: "exported-helper",
    description:
      "The package exports the GraphQL helper, so another project can call it.",
    helpers: ["runQuery"],
    otherCallers: true,
    invocations: [
      { caller: "orders" },
      { caller: "runQuery", runtimeDocArg: true, unknown: true },
    ],
  },
];

function collectSelectionFields(
  selectionSet: SelectionSetNode,
  prefix: string,
  out: Set<string>,
): void {
  for (const selection of selectionSet.selections) {
    if (selection.kind === Kind.FIELD) {
      const name = selection.name.value;
      if (name === "__typename") {
        continue;
      }
      const next = prefix === "" ? name : `${prefix}.${name}`;
      if (selection.selectionSet !== undefined) {
        collectSelectionFields(selection.selectionSet, next, out);
      } else {
        out.add(next);
      }
    } else if (selection.kind === Kind.INLINE_FRAGMENT) {
      collectSelectionFields(selection.selectionSet, prefix, out);
    }
  }
}

/** Parses a GraphQL document string and returns sorted leaf field paths (`["order.id", "order.total"]`). */
export function graphqlDocumentFields(document: string): string[] {
  const ast = parse(document);
  const fields = new Set<string>();
  for (const def of ast.definitions) {
    if (def.kind === Kind.OPERATION_DEFINITION) {
      collectSelectionFields(def.selectionSet, "", fields);
    }
  }
  return [...fields].sort();
}

function normalizeGraphqlRecorded(
  entries: readonly RecordedGraphqlOperation[],
): ExpectedAccess[] {
  return entries.map((op) => ({
    caller: op.caller,
    verb: op.operationType,
    target: op.operationName,
    fields: op.fields,
    ...(op.variables === undefined ? {} : { variables: op.variables }),
    ...(op.unknown ? { unknown: true as const } : {}),
    ...(op.mayBeUnread ? { mayBeUnread: true as const } : {}),
  }));
}

function extractGraphqlAccesses(
  summaries: readonly BehavioralSummary[],
): ExtractedAccess[] {
  const ops: ExtractedAccess[] = [];
  for (const summary of summaries) {
    if (summary.kind !== "client") {
      continue;
    }
    const semantics = summary.identity.boundaryBinding?.semantics;
    if (semantics?.name !== "graphql-operation") {
      continue;
    }
    const opName = semantics.operationName ?? null;
    const rawName = summary.identity.name;
    const stripped =
      opName !== null && rawName.endsWith(`.${opName}`)
        ? rawName.slice(0, -(opName.length + 1))
        : rawName;
    const meta = summary.metadata as
      | { graphql?: { document?: string | null } }
      | undefined;
    const doc = meta?.graphql?.document;
    const fields =
      typeof doc === "string" && doc.trim() !== ""
        ? graphqlDocumentFields(doc)
        : [];
    const variables = sortedSet(
      summary.inputs.flatMap((input) =>
        input.type === "parameter" && input.role === "variable"
          ? [input.name]
          : [],
      ),
    );
    const unread =
      summary.gaps.length > 0 || summary.confidence.level !== "high";
    ops.push({
      unit: normalizeUnitName(stripped),
      verb: semantics.operationType ?? null,
      target: opName === "" ? null : opName,
      ...(unread && fields.length === 0 ? {} : { fields }),
      ...(unread && variables.length === 0 ? {} : { variables }),
      confidence: summary.confidence.level,
    });
  }
  return ops;
}

export const graphqlKindSpec: HelperKindSpec<RecordedGraphqlOperation> = {
  kind: "graphql",
  languages: ["typescript"],
  runners: {
    typescript: { lang: "typescript", packs: ["apollo-client"] },
  },
  cases: GRAPHQL_HELPER_CASES,
  requiresVerb: true,
  normalizeRecorded: normalizeGraphqlRecorded,
  extractAccesses: extractGraphqlAccesses,
};
