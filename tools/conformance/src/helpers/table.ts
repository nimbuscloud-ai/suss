/**
 * Table read and write helper forms (DynamoDB, SQLAlchemy, `pg`).
 * `access-param` and `filter-param` are only here, because only a table call
 * has a read or write mode and columns to select by.
 */

import { extractStorageAccesses, HELPER_LANGUAGES } from "./shared.js";

import type { Language } from "../languages.js";
import type {
  ExpectedAccess,
  HelperCaseSpec,
  HelperKindSpec,
} from "./shared.js";

export const DYNAMO_RECORD_PORT = 18767;

export interface RecordedTableAccess {
  readonly caller: string;
  readonly access: "read" | "write";
  readonly table: string;
  readonly filters?: readonly string[];
  readonly partialSuffix?: string;
  readonly unknown?: true;
  readonly mayBeUnread?: true;
}

export const TABLE_HELPER_CASES: readonly HelperCaseSpec[] = [
  {
    name: "plain-param",
    description: "Helper takes a plain table name parameter.",
    helpers: ["loadRow"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "default-param",
    description:
      "Helper parameter has a default table name that one caller omits.",
    helpers: ["loadRow"],
    invocations: [{ caller: "defaultOrders" }, { caller: "users" }],
  },
  {
    name: "object-param",
    description: "Helper reads the table name from an object, dict, or hash.",
    helpers: ["loadRow"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "class-method",
    description: "Helper is a method on a table client class.",
    helpers: ["loadRow"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "ctor-prefix",
    description:
      "Table client class takes a prefix in constructor and name in method.",
    helpers: ["loadRow"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "chained-helpers",
    description: "Two helpers in a row, outer prepending a prefix for inner.",
    helpers: ["rawLoad", "appLoad"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "imported-helper",
    description: "Helper is defined in another file and imported.",
    helpers: ["loadRow"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "two-params",
    description: "Helper builds the table name from two parameters.",
    helpers: ["loadRow"],
    invocations: [{ caller: "orderItems" }, { caller: "userEvents" }],
  },
  {
    name: "access-param",
    description: "Helper takes both read/write mode and table name.",
    helpers: ["touch"],
    invocations: [{ caller: "readOrders" }, { caller: "writeOrders" }],
  },
  {
    name: "filter-param",
    description: "Helper takes both table name and filter key object.",
    helpers: ["find"],
    invocations: [
      { caller: "findOrder", recordFilters: true },
      { caller: "findUser", recordFilters: true },
    ],
  },
  {
    name: "unknown-arg",
    description:
      "One caller passes an unknown table name while another passes a literal.",
    helpers: ["loadRow"],
    invocations: [
      { caller: "orders" },
      { caller: "dynamicLoad", args: ["runtime_items"], unknown: true },
    ],
  },
  {
    name: "reassigned-param",
    description: "Helper reassigns its table parameter before querying.",
    helpers: ["loadRow"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "conditional-param",
    description: "Caller chooses between two tables with an `if` branch.",
    helpers: ["loadRow"],
    invocations: [
      { caller: "loadItem", args: [true] },
      { caller: "loadItem", args: [false] },
    ],
  },
  {
    name: "env-prefix",
    description:
      "Helper prepends a stage from an environment variable before the table name.",
    helpers: ["loadRow"],
    invocations: [
      { caller: "orders", partialSuffix: "_orders" },
      { caller: "users", partialSuffix: "_users" },
    ],
  },
  {
    name: "dict-caller",
    description:
      "One caller gets the helper from an object, dict, or hash by a key it's given.",
    helpers: ["loadRow"],
    invocations: [
      { caller: "orders" },
      { caller: "users", args: ["load"], mayBeUnread: true },
    ],
  },
  {
    name: "library-caller",
    description: "One caller hands the helper to a library, which calls it.",
    helpers: ["loadRow"],
    invocations: [{ caller: "orders" }, { caller: "users", mayBeUnread: true }],
  },
  {
    name: "spread-caller",
    description: "One caller spreads a list into the helper's parameters.",
    helpers: ["loadRow"],
    invocations: [{ caller: "orders" }, { caller: "users", mayBeUnread: true }],
  },
  {
    name: "exported-helper",
    description:
      "The package exports the helper, so a project suss doesn't read can call it.",
    helpers: ["loadRow"],
    invocations: [
      { caller: "orders" },
      { caller: "loadRow", args: ["runtime_items"], unknown: true },
    ],
  },
  {
    name: "function-as-a-default",
    description:
      "Helper parameter defaults to another function, and one caller omits that parameter.",
    helpers: ["withDefault", "plain", "archived"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "one-write-unread",
    description:
      "Table name starts as a literal and an if branch overwrites it with an unread parameter.",
    helpers: [],
    invocations: [
      { caller: "orders" },
      { caller: "orders", args: ["runtime_items"], unknown: true },
    ],
  },
  {
    name: "one-write-unread-in-a-loop",
    description:
      "Table name starts as a literal and a loop overwrites it from an unread list.",
    helpers: [],
    invocations: [
      { caller: "orders", args: [[]] },
      { caller: "orders", args: [["runtime_items"]], unknown: true },
    ],
  },
  {
    name: "address-starts-empty",
    description:
      "Table name starts empty (null, None, or nil), gets a literal in a branch, and is queried when set.",
    helpers: [],
    invocations: [{ caller: "orders", args: [true] }],
  },
  {
    name: "table-unread-as-a-whole",
    description:
      "Caller reads from a table whose whole name comes from an unread parameter.",
    helpers: [],
    invocations: [{ caller: "orders", args: ["runtime_items"], unknown: true }],
  },
];

function normalizeTableRecorded(
  entries: readonly RecordedTableAccess[],
): ExpectedAccess[] {
  return entries.map((entry) => ({
    caller: entry.caller,
    verb: entry.access,
    target: entry.table,
    ...(entry.filters === undefined ? {} : { filters: entry.filters }),
    ...(entry.partialSuffix === undefined
      ? {}
      : { partialSuffix: entry.partialSuffix }),
    ...(entry.unknown ? { unknown: true as const } : {}),
    ...(entry.mayBeUnread ? { mayBeUnread: true as const } : {}),
  }));
}

function tableAskQuestion(
  language: Language,
  access: string,
  table: string,
): string {
  const system = language === "typescript" ? "aws.dynamodb" : "postgresql";
  const verb = access === "write" ? "writes" : "reads";
  return `what ${verb} ${system}:${table}`;
}

export const tableKindSpec: HelperKindSpec<RecordedTableAccess> = {
  kind: "table",
  languages: HELPER_LANGUAGES,
  runners: {
    typescript: { lang: "typescript", packs: ["aws-dynamodb", "node"] },
    python: {
      lang: "python",
      packs: ['sqlalchemy={"storageSystem":"postgresql"}'],
    },
    ruby: { lang: "ruby", packs: ["pg-ruby"] },
  },
  cases: TABLE_HELPER_CASES,
  requiresVerb: true,
  normalizeRecorded: normalizeTableRecorded,
  extractAccesses: extractStorageAccesses,
  askQuestion: (language, verb, target) =>
    tableAskQuestion(language, verb ?? "read", target),
};
