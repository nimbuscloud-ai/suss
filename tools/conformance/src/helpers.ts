/**
 * A project's own helpers across boundary kinds (`http`, `env`, `queue`,
 * `table`, `graphql`, `bucket`, `topic`, and `response`), across TypeScript,
 * Python, and Ruby.
 *
 * Each program is run once offline (`recordHelpers.ts`) to capture what each
 * caller actually touches in `helpers/<kind>/recorded.json`. The Vitest suite
 * extracts the plain source files with `suss`, compares extracted observations
 * (and `suss ask` answers) against `recorded.json`, grades each
 * `(kind, case, language)` as `right`, `in doubt`, `missing`, or `wrong`, and
 * checks against `helpers/<kind>/bugs.json`.
 */

import fs from "node:fs";
import path from "node:path";

import { Kind, parse } from "graphql";

import { payloadKeysOf, valueWords } from "./project.js";
import { sortedSet } from "./rows.js";

import type { BehavioralSummary, TypeShape } from "@suss/behavioral-ir";
import type { SelectionSetNode } from "graphql";
import type { LanguageRunner } from "./languages.js";
import type { Status } from "./rows.js";
import type { AskJson } from "./suss.js";

export type HelperKind =
  | "http"
  | "env"
  | "queue"
  | "table"
  | "graphql"
  | "bucket"
  | "topic";

export const HELPER_KINDS: readonly HelperKind[] = [
  "http",
  "env",
  "queue",
  "table",
  "graphql",
  "bucket",
  "topic",
];

export type HelperLanguage = "typescript" | "python" | "ruby";

export const HELPER_LANGUAGES: readonly HelperLanguage[] = [
  "typescript",
  "python",
  "ruby",
];

/** Languages that have a suss pack for each helper kind. */
export const HELPER_LANGUAGES_BY_KIND: Readonly<
  Record<HelperKind, readonly HelperLanguage[]>
> = {
  http: HELPER_LANGUAGES,
  env: HELPER_LANGUAGES,
  queue: HELPER_LANGUAGES,
  table: HELPER_LANGUAGES,
  graphql: ["typescript"],
  bucket: ["typescript"],
  topic: ["typescript"],
};

export const HELPER_RUNNERS: Readonly<
  Record<HelperKind, Readonly<Partial<Record<HelperLanguage, LanguageRunner>>>>
> = {
  http: {
    typescript: { lang: "typescript", packs: ["fetch"] },
    python: { lang: "python", packs: ["httpx"] },
    ruby: { lang: "ruby", packs: ["faraday"] },
  },
  env: {
    typescript: { lang: "typescript", packs: ["node"] },
    // Python and Ruby recognize os.environ and ENV without a dedicated env pack;
    // a pack flag is passed only because `suss extract` requires at least one `-f`.
    python: { lang: "python", packs: ["httpx"] },
    ruby: { lang: "ruby", packs: ["faraday"] },
  },
  queue: {
    typescript: { lang: "typescript", packs: ["aws-sqs", "node"] },
    python: { lang: "python", packs: ["celery"] },
    ruby: { lang: "ruby", packs: ["sidekiq"] },
  },
  table: {
    typescript: { lang: "typescript", packs: ["aws-dynamodb", "node"] },
    python: {
      lang: "python",
      packs: ['sqlalchemy={"storageSystem":"postgresql"}'],
    },
    ruby: { lang: "ruby", packs: ["pg-ruby"] },
  },
  graphql: {
    typescript: { lang: "typescript", packs: ["apollo-client"] },
  },
  bucket: {
    typescript: { lang: "typescript", packs: ["aws-s3", "node"] },
  },
  topic: {
    typescript: { lang: "typescript", packs: ["aws-sns", "node"] },
  },
};

export function helperRunnerFor(
  kind: HelperKind,
  language: HelperLanguage,
): LanguageRunner {
  const runner = HELPER_RUNNERS[kind][language];
  if (runner === undefined) {
    throw new Error(`No suss runner configured for ${kind}/${language}`);
  }
  return runner;
}

export const HELPERS_DIR = path.resolve(import.meta.dirname, "../helpers");

export const RECORD_HOST = "127.0.0.1";
export const RECORD_PORT = 18765;
export const SQS_RECORD_PORT = 18766;
export const DYNAMO_RECORD_PORT = 18767;
export const GRAPHQL_RECORD_PORT = 18768;
export const S3_RECORD_PORT = 18769;
export const SNS_RECORD_PORT = 18770;
export const SQS_QUEUE_PREFIX = `http://${RECORD_HOST}:${SQS_RECORD_PORT}/000000000000/`;
export const SNS_TOPIC_PREFIX = "arn:aws:sns:us-east-1:000000000000:";
export const RECORD_STAGE = "prod";

export interface CallerInvocation {
  /** Normalized camelCase caller name (`orders`, `defaultItems`, `region`, ...). */
  readonly caller: string;
  /** Arguments passed to the caller function when recording. */
  readonly args?: readonly (string | boolean)[];
  /** True when the caller passes a runtime value static analysis cannot know. */
  readonly unknown?: true;
  /** True when suss may leave the caller unread as long as it records an unread entry. */
  readonly mayBeUnread?: true;
  /** Readable static suffix when a prefix comes from deployment environment (`${stage}-orders`). */
  readonly partialSuffix?: string;
  /** True when the case tests passing the message payload through the helper. */
  readonly recordPayload?: true;
  /** True when the case tests passing filter keys through the helper. */
  readonly recordFilters?: true;
  /** True when the case tests passing GraphQL variables through the helper. */
  readonly recordVariables?: true;
  /** True when recording passes the module's exported `RUNTIME_DOC` as the argument. */
  readonly runtimeDocArg?: true;
}

export interface HelperCaseSpec {
  readonly name: string;
  readonly description: string;
  /** Normalized camelCase names of helper units whose unread summaries are allowed. */
  readonly helpers: readonly string[];
  /** True when suss may miss a caller, so `what calls <helper>` needs a caveat if it leaves one out. */
  readonly otherCallers?: true;
  /** Invocations the recorder executes to observe every access the case performs. */
  readonly invocations: readonly CallerInvocation[];
}

export const HTTP_HELPER_CASES: readonly HelperCaseSpec[] = [
  {
    name: "plain-param",
    description: "Helper takes a plain path parameter.",
    helpers: ["load"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "default-param",
    description: "Helper parameter has a default that one caller omits.",
    helpers: ["load"],
    invocations: [{ caller: "defaultItems" }, { caller: "orders" }],
  },
  {
    name: "object-param",
    description: "Helper reads the path from an object, dict, or hash.",
    helpers: ["load"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "class-method",
    description: "Helper is a method on a client class.",
    helpers: ["load"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "ctor-base-url",
    description:
      "Client class takes base URL in constructor and path in method.",
    helpers: ["load"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "chained-helpers",
    description: "Two helpers in a row, outer forwarding to inner.",
    helpers: ["sendGet", "apiGet"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "imported-helper",
    description: "Helper is defined in another file and imported.",
    helpers: ["load"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "two-params-path",
    description: "Helper builds the request path from two parameters.",
    helpers: ["load"],
    invocations: [{ caller: "order" }, { caller: "user" }],
  },
  {
    name: "method-param",
    description: "Helper takes both HTTP method and path as parameters.",
    helpers: ["request", "sendRequest"],
    invocations: [{ caller: "createOrder" }, { caller: "deleteOrder" }],
  },
  {
    name: "unknown-arg",
    description:
      "One caller passes an unknown argument while another passes a literal.",
    helpers: ["load"],
    invocations: [
      { caller: "orders" },
      { caller: "dynamicItem", args: ["/runtime"], unknown: true },
    ],
  },
  {
    name: "reassigned-param",
    description: "Helper reassigns its path parameter before sending.",
    helpers: ["load"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "conditional-param",
    description: "Caller chooses between two paths with an `if` branch.",
    helpers: ["load"],
    invocations: [
      { caller: "loadItem", args: [true] },
      { caller: "loadItem", args: [false] },
    ],
  },
  {
    name: "dict-caller",
    description:
      "One caller gets the helper from an object, dict, or hash by a key it's given.",
    helpers: ["load"],
    otherCallers: true,
    invocations: [
      { caller: "orders" },
      { caller: "users", args: ["load"], mayBeUnread: true },
    ],
  },
  {
    name: "library-caller",
    description: "One caller hands the helper to a library, which calls it.",
    helpers: ["load"],
    otherCallers: true,
    invocations: [{ caller: "orders" }, { caller: "users", mayBeUnread: true }],
  },
  {
    name: "spread-caller",
    description: "One caller spreads a list into the helper's parameters.",
    helpers: ["load"],
    otherCallers: true,
    invocations: [{ caller: "orders" }, { caller: "users", mayBeUnread: true }],
  },
  {
    name: "exported-helper",
    description:
      "The package exports the helper, so a project suss doesn't read can call it.",
    helpers: ["load"],
    otherCallers: true,
    invocations: [
      { caller: "orders" },
      { caller: "load", args: ["/runtime"], unknown: true },
    ],
  },
];

/**
 * Helper forms for environment variable lookups (`process.env[name]`,
 * `os.environ[name]`, `ENV[name]`). `method-param` is omitted because
 * environment lookups have no HTTP method or read/write verb.
 */
export const ENV_HELPER_CASES: readonly HelperCaseSpec[] = [
  {
    name: "plain-param",
    description: "Helper takes a plain variable name parameter.",
    helpers: ["setting"],
    invocations: [{ caller: "region" }, { caller: "bucket" }],
  },
  {
    name: "default-param",
    description: "Helper parameter has a default that one caller omits.",
    helpers: ["setting"],
    invocations: [{ caller: "defaultRegion" }, { caller: "bucket" }],
  },
  {
    name: "object-param",
    description:
      "Helper reads the variable name from an object, dict, or hash.",
    helpers: ["setting"],
    invocations: [{ caller: "region" }, { caller: "bucket" }],
  },
  {
    name: "class-method",
    description: "Helper is a method on a config class.",
    helpers: ["setting"],
    invocations: [{ caller: "region" }, { caller: "bucket" }],
  },
  {
    name: "ctor-prefix",
    description:
      "Config class takes a variable prefix in constructor and key in method.",
    helpers: ["setting"],
    invocations: [{ caller: "region" }, { caller: "bucket" }],
  },
  {
    name: "chained-helpers",
    description: "Two helpers in a row, outer prepending a prefix for inner.",
    helpers: ["rawSetting", "appSetting"],
    invocations: [{ caller: "region" }, { caller: "bucket" }],
  },
  {
    name: "imported-helper",
    description: "Helper is defined in another file and imported.",
    helpers: ["setting"],
    invocations: [{ caller: "region" }, { caller: "bucket" }],
  },
  {
    name: "two-params",
    description: "Helper builds the variable name from two parameters.",
    helpers: ["setting"],
    invocations: [{ caller: "ordersHost" }, { caller: "usersPort" }],
  },
  {
    name: "unknown-arg",
    description:
      "One caller passes an unknown argument while another passes a literal.",
    helpers: ["setting"],
    invocations: [
      { caller: "region" },
      { caller: "dynamicSetting", args: ["RUNTIME_KEY"], unknown: true },
    ],
  },
  {
    name: "reassigned-param",
    description: "Helper reassigns its parameter before reading the variable.",
    helpers: ["setting"],
    invocations: [{ caller: "region" }, { caller: "bucket" }],
  },
  {
    name: "conditional-param",
    description:
      "Caller chooses between two variable names with an `if` branch.",
    helpers: ["setting"],
    invocations: [
      { caller: "loadSetting", args: [true] },
      { caller: "loadSetting", args: [false] },
    ],
  },
  {
    name: "dict-caller",
    description:
      "One caller gets the helper from an object, dict, or hash by a key it's given.",
    helpers: ["setting"],
    otherCallers: true,
    invocations: [
      { caller: "region" },
      { caller: "bucket", args: ["setting"], mayBeUnread: true },
    ],
  },
  {
    name: "library-caller",
    description: "One caller hands the helper to a library, which calls it.",
    helpers: ["setting"],
    otherCallers: true,
    invocations: [
      { caller: "region" },
      { caller: "bucket", mayBeUnread: true },
    ],
  },
  {
    name: "spread-caller",
    description: "One caller spreads a list into the helper's parameters.",
    helpers: ["setting"],
    otherCallers: true,
    invocations: [
      { caller: "region" },
      { caller: "bucket", mayBeUnread: true },
    ],
  },
  {
    name: "exported-helper",
    description:
      "The package exports the helper, so a project suss doesn't read can call it.",
    helpers: ["setting"],
    otherCallers: true,
    invocations: [
      { caller: "region" },
      { caller: "setting", args: ["RUNTIME_KEY"], unknown: true },
    ],
  },
];

/**
 * Helper forms for queues and jobs (SQS, Celery, Sidekiq). `body-param`
 * replaces `method-param`, because a send has no verb but does have a body,
 * and `env-prefix` is here because queue names often start with the stage.
 */
export const QUEUE_HELPER_CASES: readonly HelperCaseSpec[] = [
  {
    name: "plain-param",
    description: "Helper takes a plain queue name parameter.",
    helpers: ["publish"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "default-param",
    description:
      "Helper parameter has a default queue name that one caller omits.",
    helpers: ["publish"],
    invocations: [{ caller: "defaultOrders" }, { caller: "users" }],
  },
  {
    name: "object-param",
    description: "Helper reads the queue name from an object, dict, or hash.",
    helpers: ["publish"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "class-method",
    description: "Helper is a method on a queue client class.",
    helpers: ["publish"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "ctor-prefix",
    description:
      "Queue client class takes a prefix in constructor and name in method.",
    helpers: ["publish"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "chained-helpers",
    description: "Two helpers in a row, outer prepending a prefix for inner.",
    helpers: ["rawPublish", "appPublish"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "imported-helper",
    description: "Helper is defined in another file and imported.",
    helpers: ["publish"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "two-params",
    description: "Helper builds the queue name from two parameters.",
    helpers: ["publish"],
    invocations: [{ caller: "createOrder" }, { caller: "deleteUser" }],
  },
  {
    name: "body-param",
    description: "Helper takes both the queue name and the message body.",
    helpers: ["publish"],
    invocations: [
      { caller: "enqueueOrder", recordPayload: true },
      { caller: "enqueueUser", recordPayload: true },
    ],
  },
  {
    name: "unknown-arg",
    description:
      "One caller passes an unknown queue name while another passes a literal.",
    helpers: ["publish"],
    invocations: [
      { caller: "orders" },
      { caller: "dynamicSend", args: ["runtime-queue"], unknown: true },
    ],
  },
  {
    name: "reassigned-param",
    description: "Helper reassigns its queue parameter before sending.",
    helpers: ["publish"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "conditional-param",
    description: "Caller chooses between two queues with an `if` branch.",
    helpers: ["publish"],
    invocations: [
      { caller: "enqueueItem", args: [true] },
      { caller: "enqueueItem", args: [false] },
    ],
  },
  {
    name: "env-prefix",
    description:
      "Helper prepends a stage from an environment variable before the queue name.",
    helpers: ["publish"],
    invocations: [
      { caller: "orders", partialSuffix: "-orders" },
      { caller: "users", partialSuffix: "-users" },
    ],
  },
  {
    name: "dict-caller",
    description:
      "One caller gets the helper from an object, dict, or hash by a key it's given.",
    helpers: ["publish"],
    invocations: [
      { caller: "orders" },
      { caller: "users", args: ["publish"], mayBeUnread: true },
    ],
  },
  {
    name: "library-caller",
    description: "One caller hands the helper to a library, which calls it.",
    helpers: ["publish"],
    invocations: [{ caller: "orders" }, { caller: "users", mayBeUnread: true }],
  },
  {
    name: "spread-caller",
    description: "One caller spreads a list into the helper's parameters.",
    helpers: ["publish"],
    invocations: [{ caller: "orders" }, { caller: "users", mayBeUnread: true }],
  },
  {
    name: "exported-helper",
    description:
      "The package exports the helper, so a project suss doesn't read can call it.",
    helpers: ["publish"],
    invocations: [
      { caller: "orders" },
      { caller: "publish", args: ["runtime-queue"], unknown: true },
    ],
  },
];

/**
 * Helper forms for table reads and writes (DynamoDB, SQLAlchemy, `pg`).
 * `access-param` and `filter-param` are only here, because only a table call
 * has a read or write mode and columns to select by.
 */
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
];

/**
 * Helper forms for GraphQL client operations (`@apollo/client` in TypeScript).
 * Python (`gql`) and Ruby (`graphql-client`) are omitted because suss has no
 * GraphQL client pack for them yet.
 */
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

/**
 * Helper forms for S3 bucket and key-prefix accesses (`@aws-sdk/client-s3` in
 * TypeScript). Python and Ruby are omitted because suss has no S3/bucket pack
 * for them yet.
 */
export const BUCKET_HELPER_CASES: readonly HelperCaseSpec[] = [
  {
    name: "plain-param",
    description: "Helper takes a plain S3 bucket parameter.",
    helpers: ["readObject"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "default-param",
    description: "Helper bucket parameter has a default that one caller omits.",
    helpers: ["readObject"],
    invocations: [{ caller: "defaultOrders" }, { caller: "users" }],
  },
  {
    name: "object-param",
    description: "Helper reads the bucket name from an options object.",
    helpers: ["readObject"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "class-method",
    description: "Helper is a method on a bucket store class.",
    helpers: ["readObject"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "ctor-prefix",
    description:
      "Class takes a bucket prefix in constructor and suffix in method.",
    helpers: ["readObject"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "chained-helpers",
    description: "Two helpers in a row forwarding a bucket name.",
    helpers: ["readObject", "fetchObject"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "imported-helper",
    description: "S3 helper is defined in another file and imported.",
    helpers: ["readObject"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "two-params",
    description: "Helper builds the bucket name from two parameters.",
    helpers: ["readObject"],
    invocations: [{ caller: "orderExports" }, { caller: "userAvatars" }],
  },
  {
    name: "access-param",
    description: "Helper chooses GetObject vs PutObject from a mode parameter.",
    helpers: ["touch"],
    invocations: [{ caller: "readOrders" }, { caller: "writeOrders" }],
  },
  {
    name: "key-prefix-param",
    description:
      "Helper passes both bucket name and key prefix to ListObjectsV2.",
    helpers: ["listPrefix"],
    invocations: [
      { caller: "listOrders", recordFilters: true },
      { caller: "listUsers", recordFilters: true },
    ],
  },
  {
    name: "unknown-arg",
    description:
      "One caller passes an unknown bucket while another passes a literal.",
    helpers: ["readObject"],
    invocations: [
      { caller: "orders" },
      { caller: "dynamicRead", args: ["runtime-bucket"], unknown: true },
    ],
  },
  {
    name: "reassigned-param",
    description: "Helper reassigns its bucket parameter before sending.",
    helpers: ["readObject"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "conditional-param",
    description:
      "Caller picks one of two buckets with a conditional expression.",
    helpers: ["readObject"],
    invocations: [
      { caller: "loadItem", args: [true] },
      { caller: "loadItem", args: [false] },
    ],
  },
  {
    name: "env-prefix",
    description:
      "Helper prepends STAGE from process.env before the bucket name.",
    helpers: ["readObject"],
    invocations: [
      { caller: "orders", partialSuffix: "-orders" },
      { caller: "users", partialSuffix: "-users" },
    ],
  },
  {
    name: "dict-caller",
    description: "One caller gets the S3 helper from an object by key.",
    helpers: ["readObject"],
    otherCallers: true,
    invocations: [
      { caller: "orders" },
      { caller: "users", args: ["readObject"], mayBeUnread: true },
    ],
  },
  {
    name: "library-caller",
    description: "One caller hands the S3 helper to Promise.then.",
    helpers: ["readObject"],
    otherCallers: true,
    invocations: [{ caller: "orders" }, { caller: "users", mayBeUnread: true }],
  },
  {
    name: "spread-caller",
    description: "One caller spreads a tuple into the S3 helper.",
    helpers: ["readObject"],
    otherCallers: true,
    invocations: [{ caller: "orders" }, { caller: "users", mayBeUnread: true }],
  },
  {
    name: "exported-helper",
    description:
      "The package exports the S3 helper so another project can call it.",
    helpers: ["readObject"],
    otherCallers: true,
    invocations: [
      { caller: "orders" },
      { caller: "readObject", args: ["runtime-bucket"], unknown: true },
    ],
  },
];

/**
 * Helper forms for SNS topic publishes (`@aws-sdk/client-sns` in TypeScript).
 * Python and Ruby are omitted because suss has no SNS or Kafka pack for them yet.
 */
export const TOPIC_HELPER_CASES: readonly HelperCaseSpec[] = [
  {
    name: "plain-param",
    description: "Helper takes a plain topic name parameter.",
    helpers: ["publish"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "default-param",
    description: "Helper topic parameter has a default that one caller omits.",
    helpers: ["publish"],
    invocations: [{ caller: "defaultOrders" }, { caller: "users" }],
  },
  {
    name: "object-param",
    description: "Helper reads the topic name from an options object.",
    helpers: ["publish"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "class-method",
    description: "Helper is a method on a topic bus class.",
    helpers: ["publish"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "ctor-prefix",
    description:
      "Class takes a topic prefix in constructor and suffix in method.",
    helpers: ["publish"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "chained-helpers",
    description: "Two helpers in a row forwarding a topic name.",
    helpers: ["publish", "emit"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "imported-helper",
    description: "SNS helper is defined in another file and imported.",
    helpers: ["publish"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "two-params",
    description: "Helper builds the topic name from two parameters.",
    helpers: ["publish"],
    invocations: [{ caller: "orderCreated" }, { caller: "userDeleted" }],
  },
  {
    name: "body-param",
    description: "Helper takes both topic name and message payload.",
    helpers: ["publish"],
    invocations: [
      { caller: "publishOrder", recordPayload: true },
      { caller: "publishUser", recordPayload: true },
    ],
  },
  {
    name: "unknown-arg",
    description:
      "One caller passes an unknown topic while another passes a literal.",
    helpers: ["publish"],
    invocations: [
      { caller: "orders" },
      { caller: "dynamicPublish", args: ["runtime-topic"], unknown: true },
    ],
  },
  {
    name: "reassigned-param",
    description: "Helper reassigns its topic parameter before publishing.",
    helpers: ["publish"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "conditional-param",
    description: "Caller picks one of two topics in a conditional expression.",
    helpers: ["publish"],
    invocations: [
      { caller: "emitEvent", args: [true] },
      { caller: "emitEvent", args: [false] },
    ],
  },
  {
    name: "env-prefix",
    description:
      "Helper prepends STAGE from process.env before the topic name.",
    helpers: ["publish"],
    invocations: [
      { caller: "orders", partialSuffix: "-orders" },
      { caller: "users", partialSuffix: "-users" },
    ],
  },
  {
    name: "dict-caller",
    description: "One caller gets the SNS helper from an object by key.",
    helpers: ["publish"],
    otherCallers: true,
    invocations: [
      { caller: "orders" },
      { caller: "users", args: ["publish"], mayBeUnread: true },
    ],
  },
  {
    name: "library-caller",
    description: "One caller hands the SNS helper to Promise.then.",
    helpers: ["publish"],
    otherCallers: true,
    invocations: [{ caller: "orders" }, { caller: "users", mayBeUnread: true }],
  },
  {
    name: "spread-caller",
    description: "One caller spreads a tuple into the SNS helper.",
    helpers: ["publish"],
    otherCallers: true,
    invocations: [{ caller: "orders" }, { caller: "users", mayBeUnread: true }],
  },
  {
    name: "exported-helper",
    description:
      "The package exports the SNS helper so another project can call it.",
    helpers: ["publish"],
    otherCallers: true,
    invocations: [
      { caller: "orders" },
      { caller: "publish", args: ["runtime-topic"], unknown: true },
    ],
  },
];

export const HELPER_CASES_BY_KIND: Readonly<
  Record<HelperKind, readonly HelperCaseSpec[]>
> = {
  http: HTTP_HELPER_CASES,
  env: ENV_HELPER_CASES,
  queue: QUEUE_HELPER_CASES,
  table: TABLE_HELPER_CASES,
  graphql: GRAPHQL_HELPER_CASES,
  bucket: BUCKET_HELPER_CASES,
  topic: TOPIC_HELPER_CASES,
};

export interface RecordedHttpRequest {
  readonly caller: string;
  readonly method: string;
  readonly path: string;
  readonly unknown?: true;
  readonly mayBeUnread?: true;
}

export interface RecordedEnvRead {
  readonly caller: string;
  readonly variable: string;
  readonly unknown?: true;
  readonly mayBeUnread?: true;
}

export interface RecordedQueueSend {
  readonly caller: string;
  readonly queue: string;
  readonly payload?: readonly string[];
  readonly partialSuffix?: string;
  readonly unknown?: true;
  readonly mayBeUnread?: true;
}

export interface RecordedTableAccess {
  readonly caller: string;
  readonly access: "read" | "write";
  readonly table: string;
  readonly filters?: readonly string[];
  readonly partialSuffix?: string;
  readonly unknown?: true;
  readonly mayBeUnread?: true;
}

export interface RecordedGraphqlOperation {
  readonly caller: string;
  readonly operationType: "query" | "mutation" | "subscription";
  readonly operationName: string;
  readonly fields: readonly string[];
  readonly variables?: readonly string[];
  readonly unknown?: true;
  readonly mayBeUnread?: true;
}

export interface RecordedBucketAccess {
  readonly caller: string;
  readonly access: "read" | "write";
  readonly bucket: string;
  readonly prefixes?: readonly string[];
  readonly partialSuffix?: string;
  readonly unknown?: true;
  readonly mayBeUnread?: true;
}

export interface RecordedTopicPublish {
  readonly caller: string;
  readonly topic: string;
  readonly payload?: readonly string[];
  readonly partialSuffix?: string;
  readonly unknown?: true;
  readonly mayBeUnread?: true;
}

export type RecordedEntry =
  | RecordedHttpRequest
  | RecordedEnvRead
  | RecordedQueueSend
  | RecordedTableAccess
  | RecordedGraphqlOperation
  | RecordedBucketAccess
  | RecordedTopicPublish;

export type RecordedFile<T extends RecordedEntry = RecordedEntry> = Readonly<
  Record<string, Readonly<Partial<Record<HelperLanguage, readonly T[]>>>>
>;

export type Verdict = "right" | "in doubt" | "missing" | "silent" | "wrong";

export interface HelperBugEntry {
  readonly case: string;
  readonly language: HelperLanguage;
  readonly verdict: Exclude<Verdict, "right">;
  readonly detail: string;
}

export interface HelperBugsFile {
  readonly bugs: readonly HelperBugEntry[];
}

/** Normalized target recorded at runtime for any helper kind. */
export interface ExpectedAccess {
  readonly caller: string;
  readonly verb: string | null;
  readonly target: string;
  readonly payload?: readonly string[];
  readonly filters?: readonly string[];
  readonly fields?: readonly string[];
  readonly variables?: readonly string[];
  readonly partialSuffix?: string;
  readonly unknown?: true;
  readonly mayBeUnread?: true;
}

/** Normalized observation extracted from `BehavioralSummary`. */
export interface ExtractedAccess {
  readonly unit: string;
  readonly verb: string | null;
  readonly target: string | null;
  readonly payload?: readonly string[];
  readonly filters?: readonly string[];
  readonly fields?: readonly string[];
  readonly variables?: readonly string[];
  readonly confidence: string;
}

export interface GradeResult {
  readonly kind: HelperKind;
  readonly caseName: string;
  readonly language: HelperLanguage;
  readonly verdict: Verdict;
  readonly detail: string;
}

/** Converts snake_case or receiver-qualified names (`Client#create_order`, `App.region`) to camelCase. */
export function normalizeUnitName(raw: string): string {
  const leaf = raw.split(/[.#:/]/).at(-1) ?? raw;
  return leaf.replace(/_([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());
}

/** Converts camelCase (`createOrder`) to snake_case (`create_order`) for Python/Ruby invocation. */
export function toSnakeCase(name: string): string {
  return name.replace(/[A-Z]/g, (ch) => `_${ch.toLowerCase()}`);
}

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

export function normalizeRecorded(
  kind: HelperKind,
  entries: readonly RecordedEntry[],
): ExpectedAccess[] {
  if (kind === "http") {
    return (entries as readonly RecordedHttpRequest[]).map((req) => ({
      caller: req.caller,
      verb: req.method.toUpperCase(),
      target: req.path,
      ...(req.unknown ? { unknown: true as const } : {}),
      ...(req.mayBeUnread ? { mayBeUnread: true as const } : {}),
    }));
  }
  if (kind === "env") {
    return (entries as readonly RecordedEnvRead[]).map((read) => ({
      caller: read.caller,
      verb: null,
      target: read.variable,
      ...(read.unknown ? { unknown: true as const } : {}),
      ...(read.mayBeUnread ? { mayBeUnread: true as const } : {}),
    }));
  }
  if (kind === "queue") {
    return (entries as readonly RecordedQueueSend[]).map((send) => ({
      caller: send.caller,
      verb: null,
      target: send.queue,
      ...(send.payload === undefined ? {} : { payload: send.payload }),
      ...(send.partialSuffix === undefined
        ? {}
        : { partialSuffix: send.partialSuffix }),
      ...(send.unknown ? { unknown: true as const } : {}),
      ...(send.mayBeUnread ? { mayBeUnread: true as const } : {}),
    }));
  }
  if (kind === "graphql") {
    return (entries as readonly RecordedGraphqlOperation[]).map((op) => ({
      caller: op.caller,
      verb: op.operationType,
      target: op.operationName,
      fields: op.fields,
      ...(op.variables === undefined ? {} : { variables: op.variables }),
      ...(op.unknown ? { unknown: true as const } : {}),
      ...(op.mayBeUnread ? { mayBeUnread: true as const } : {}),
    }));
  }
  if (kind === "bucket") {
    return (entries as readonly RecordedBucketAccess[]).map((entry) => ({
      caller: entry.caller,
      verb: entry.access,
      target: entry.bucket,
      ...(entry.prefixes === undefined ? {} : { filters: entry.prefixes }),
      ...(entry.partialSuffix === undefined
        ? {}
        : { partialSuffix: entry.partialSuffix }),
      ...(entry.unknown ? { unknown: true as const } : {}),
      ...(entry.mayBeUnread ? { mayBeUnread: true as const } : {}),
    }));
  }
  if (kind === "topic") {
    return (entries as readonly RecordedTopicPublish[]).map((entry) => ({
      caller: entry.caller,
      verb: null,
      target: entry.topic,
      ...(entry.payload === undefined ? {} : { payload: entry.payload }),
      ...(entry.partialSuffix === undefined
        ? {}
        : { partialSuffix: entry.partialSuffix }),
      ...(entry.unknown ? { unknown: true as const } : {}),
      ...(entry.mayBeUnread ? { mayBeUnread: true as const } : {}),
    }));
  }
  return (entries as readonly RecordedTableAccess[]).map((entry) => ({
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

function normalizeQueueChannel(
  messageBus: string,
  raw: string | null,
): string | null {
  if (raw === null || raw === "") {
    return null;
  }
  if (messageBus === "aws_sqs" && raw.startsWith(SQS_QUEUE_PREFIX)) {
    const trimmed = raw.slice(SQS_QUEUE_PREFIX.length);
    return trimmed === "" ? null : trimmed;
  }
  if (messageBus === "aws.sns" && raw.startsWith(SNS_TOPIC_PREFIX)) {
    const trimmed = raw.slice(SNS_TOPIC_PREFIX.length);
    return trimmed === "" ? null : trimmed;
  }
  if (messageBus === "sidekiq" && raw.includes("#")) {
    const [queue] = raw.split("#");
    return queue === undefined || queue === "" ? null : queue;
  }
  return raw;
}

/** Extracts normalized observations from summaries for one helper kind. */
export function extractHelperAccesses(
  kind: HelperKind,
  summaries: readonly BehavioralSummary[],
): ExtractedAccess[] {
  if (kind === "http") {
    const calls: ExtractedAccess[] = [];
    for (const summary of summaries) {
      if (summary.kind !== "client") {
        continue;
      }
      const semantics = summary.identity.boundaryBinding?.semantics;
      if (semantics?.name !== "rest") {
        continue;
      }
      calls.push({
        unit: normalizeUnitName(summary.identity.name),
        verb: semantics.method === null ? null : semantics.method.toUpperCase(),
        target: semantics.path === "" ? null : semantics.path,
        confidence: summary.confidence.level,
      });
    }
    return calls;
  }

  if (kind === "env") {
    const reads: ExtractedAccess[] = [];
    for (const summary of summaries) {
      const unit = normalizeUnitName(summary.identity.name);
      for (const transition of summary.transitions) {
        for (const effect of transition.effects) {
          if (
            effect.type !== "interaction" ||
            effect.interaction.class !== "config-read"
          ) {
            continue;
          }
          const raw = effect.interaction.name;
          reads.push({
            unit,
            verb: null,
            target: raw === null || raw === "" ? null : raw,
            confidence: summary.confidence.level,
          });
        }
      }
    }
    return reads;
  }

  if (kind === "queue" || kind === "topic") {
    const sends: ExtractedAccess[] = [];
    for (const summary of summaries) {
      const unit = normalizeUnitName(summary.identity.name);
      for (const transition of summary.transitions) {
        for (const effect of transition.effects) {
          if (
            effect.type !== "interaction" ||
            effect.interaction.class !== "message-send" ||
            effect.binding.semantics.name !== "message-bus"
          ) {
            continue;
          }
          const target = normalizeQueueChannel(
            effect.binding.semantics.messageBus,
            effect.binding.semantics.channel,
          );
          const payload = payloadKeysOf(effect.interaction.body);
          sends.push({
            unit,
            verb: null,
            target,
            ...(payload.length === 0 ? {} : { payload }),
            confidence: summary.confidence.level,
          });
        }
      }
    }
    return sends;
  }

  if (kind === "graphql") {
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
      ops.push({
        unit: normalizeUnitName(stripped),
        verb: semantics.operationType ?? null,
        target: opName === "" ? null : opName,
        ...(fields.length === 0 ? {} : { fields }),
        ...(variables.length === 0 ? {} : { variables }),
        confidence: summary.confidence.level,
      });
    }
    return ops;
  }

  const accesses: ExtractedAccess[] = [];
  for (const summary of summaries) {
    const unit = normalizeUnitName(summary.identity.name);
    for (const transition of summary.transitions) {
      for (const effect of transition.effects) {
        if (
          effect.type !== "interaction" ||
          effect.interaction.class !== "storage-access" ||
          effect.binding.semantics.name !== "storage"
        ) {
          continue;
        }
        const raw = effect.binding.semantics.container;
        const filters = sortedSet(effect.interaction.selector ?? []);
        accesses.push({
          unit,
          verb: effect.interaction.kind,
          target: raw === null || raw === "" ? null : raw,
          ...(filters.length === 0 ? {} : { filters }),
          confidence: summary.confidence.level,
        });
      }
    }
  }
  return accesses;
}

function queueAskQuestion(language: HelperLanguage, queue: string): string {
  if (language === "typescript") {
    return `what writes bus:aws_sqs ${SQS_QUEUE_PREFIX}${queue}`;
  }
  if (language === "python") {
    return `what writes bus:celery ${queue}`;
  }
  return `what writes bus:sidekiq ${queue}#WorkJob`;
}

function tableAskQuestion(
  language: HelperLanguage,
  access: string,
  table: string,
): string {
  const system = language === "typescript" ? "aws.dynamodb" : "postgresql";
  const verb = access === "write" ? "writes" : "reads";
  return `what ${verb} ${system}:${table}`;
}

/**
 * Questions `gradeHelperCase` will actually consult for one case: only concrete
 * items where `extracted` has a matching `(caller, verb, target)` observation.
 */
export function askQuestionsNeeded(
  kind: HelperKind,
  expected: readonly ExpectedAccess[],
  extracted: readonly ExtractedAccess[],
  language: HelperLanguage,
): string[] {
  const matched = expected.filter(
    (item) =>
      item.unknown !== true &&
      item.partialSuffix === undefined &&
      extracted.some(
        (access) =>
          access.unit === item.caller &&
          access.verb === item.verb &&
          access.target === item.target,
      ),
  );
  return askQuestionsFor(kind, matched, language);
}

function bucketAskQuestion(access: string, bucket: string): string {
  const verb = access === "write" ? "writes" : "reads";
  return `what ${verb} s3:${bucket}`;
}

function topicAskQuestion(topic: string): string {
  return `what writes bus:aws.sns ${SNS_TOPIC_PREFIX}${topic}`;
}

/** Questions to ask `suss ask` for one kind, language, and recorded concrete accesses. */
export function askQuestionsFor(
  kind: HelperKind,
  expected: readonly ExpectedAccess[],
  language: HelperLanguage,
): string[] {
  const concrete = expected.filter(
    (item) => item.unknown !== true && item.partialSuffix === undefined,
  );
  if (kind === "http") {
    return [
      ...new Set(
        concrete.map((item) => `what calls ${item.verb} ${item.target}`),
      ),
    ];
  }
  if (kind === "queue") {
    return [
      ...new Set(
        concrete.map((item) => queueAskQuestion(language, item.target)),
      ),
    ];
  }
  if (kind === "table") {
    return [
      ...new Set(
        concrete.map((item) =>
          tableAskQuestion(language, item.verb ?? "read", item.target),
        ),
      ),
    ];
  }
  if (kind === "bucket") {
    return [
      ...new Set(
        concrete.map((item) =>
          bucketAskQuestion(item.verb ?? "read", item.target),
        ),
      ),
    ];
  }
  if (kind === "topic") {
    return [...new Set(concrete.map((item) => topicAskQuestion(item.target)))];
  }
  return [];
}

/** Asks who calls the case's helper, by the name the helper has in that language. */
export function callerListQuestion(
  spec: HelperCaseSpec,
  language: HelperLanguage,
): string {
  const helper = spec.helpers[0];
  return `what calls ${language === "typescript" ? helper : toSnakeCase(helper)}`;
}

const VERDICTS_FROM_BEST: readonly Verdict[] = [
  "right",
  "in doubt",
  "missing",
  "silent",
  "wrong",
];

function worseOf(one: Verdict, other: Verdict): Verdict {
  return VERDICTS_FROM_BEST.indexOf(one) > VERDICTS_FROM_BEST.indexOf(other)
    ? one
    : other;
}

/**
 * Grades the list of the helper's callers on top of the case's own grade.
 * A list with every caller that ran is right, and so is one with a caveat.
 * Any other list is `silent`, since it looks as if nobody else calls the
 * helper. The case keeps its own mistakes in the detail, so that a fix for
 * one of the two shows.
 */
export function gradeCallerList(
  graded: GradeResult,
  spec: HelperCaseSpec,
  expected: readonly ExpectedAccess[],
  answer: AskJson,
): GradeResult {
  const listed = new Set(
    answer.items.map(({ unit }) => normalizeUnitName(unit ?? "")),
  );
  const callers = new Set(expected.map(({ caller }) => caller));
  // The recorder calls an exported helper itself, as another project would.
  const leftOut = [...callers]
    .filter((caller) => !listed.has(caller))
    .map((caller) =>
      spec.helpers.includes(caller) ? "other projects" : caller,
    );
  if (leftOut.length === 0 || answer.caveats.length > 0) {
    return graded;
  }

  const mistake = `ask "${answer.question}" leaves out ${leftOut.join(", ")} without a caveat`;
  return {
    ...graded,
    verdict: worseOf(graded.verdict, "silent"),
    detail:
      graded.verdict === "right" ? mistake : `${graded.detail}; ${mistake}`,
  };
}

function formatTarget(verb: string | null, target: string): string {
  return verb === null ? target : `${verb} ${target}`;
}

function hasFullTarget(access: ExtractedAccess): boolean {
  return access.target !== null && !access.target.includes("{");
}

function isConcreteAccess(kind: HelperKind, access: ExtractedAccess): boolean {
  if (!hasFullTarget(access)) {
    return false;
  }
  return kind === "http" ||
    kind === "table" ||
    kind === "graphql" ||
    kind === "bucket"
    ? access.verb !== null
    : true;
}

function isConfidentAccess(kind: HelperKind, access: ExtractedAccess): boolean {
  return isConcreteAccess(kind, access) && access.confidence === "high";
}

function accessKey(unit: string, verb: string | null, target: string): string {
  return `${unit}|${verb ?? ""}|${target}`;
}

function sameSortedList(
  actual: readonly string[] | undefined,
  expected: readonly string[],
): boolean {
  if (actual === undefined || actual.length !== expected.length) {
    return false;
  }
  const a = [...actual].sort();
  const b = [...expected].sort();
  return a.every((value, index) => value === b[index]);
}

function matchesPartialSuffix(target: string | null, suffix: string): boolean {
  return Boolean(target?.includes("{") && target.endsWith(suffix));
}

/**
 * Grades extracted observations (and optional `suss ask` results) for one
 * `(kind, case, language)` against the recorded accesses.
 *
 * Rules:
 * - Unread observations (`target === null` or `{...}`) on a helper unit are allowed.
 * - Any observation with a full target (at any confidence level) that is not in the
 *   recorded concrete `(caller, verb, target)` set counts as `wrong`
 *   (including accesses attributed to a helper or wrong targets on a caller).
 * - For `unknown` caller entries, any full target counts as `wrong`, an unread
 *   observation satisfies it, and absence is `missing`.
 * - For `partialSuffix` caller entries (such as `${stage}-orders`), a high-confidence
 *   partial target with an unread prefix ending in `partialSuffix` is `right`, a
 *   concrete target or wrong suffix is `wrong`, a low-confidence or fully unread
 *   observation is `in doubt`, and absence is `missing`.
 * - For `mayBeUnread` caller entries, either the recorded value or an unread
 *   observation satisfies it (`right`), absence is `silent`, and another
 *   caller's value is `wrong`.
 * - For concrete caller entries, an exact high-confidence match (including expected
 *   `payload` keys when specified) satisfies it; a low-confidence match with the
 *   recorded value, or an unread observation on that caller, is `in doubt`;
 *   absence is `missing`.
 */
export function gradeHelperCase(
  kind: HelperKind,
  spec: HelperCaseSpec,
  language: HelperLanguage,
  expected: readonly ExpectedAccess[],
  extracted: readonly ExtractedAccess[],
  askResults: ReadonlyMap<string, AskJson> = new Map(),
): GradeResult {
  const helperNames = new Set(spec.helpers.map(normalizeUnitName));
  const concrete = expected.filter(
    (item) => item.unknown !== true && item.partialSuffix === undefined,
  );
  const partialItems = expected.filter(
    (item) => item.unknown !== true && item.partialSuffix !== undefined,
  );
  const unknownItems = expected.filter((item) => item.unknown === true);
  const concreteKeys = new Set(
    concrete.map((item) => accessKey(item.caller, item.verb, item.target)),
  );
  const concreteTargetsByCaller = new Map<string, Set<string>>();
  for (const item of concrete) {
    let targets = concreteTargetsByCaller.get(item.caller);
    if (targets === undefined) {
      targets = new Set();
      concreteTargetsByCaller.set(item.caller, targets);
    }
    targets.add(item.target);
  }
  const partialSuffixesByCaller = new Map<string, Set<string>>();
  for (const item of partialItems) {
    let suffixes = partialSuffixesByCaller.get(item.caller);
    if (suffixes === undefined) {
      suffixes = new Set();
      partialSuffixesByCaller.set(item.caller, suffixes);
    }
    suffixes.add(item.partialSuffix as string);
  }
  const unknownCallers = new Set(unknownItems.map((item) => item.caller));

  const wrong: string[] = [];
  const silent: string[] = [];
  const missing: string[] = [];
  const inDoubt: string[] = [];

  for (const access of extracted) {
    if (!hasFullTarget(access)) {
      if (
        access.target?.includes("{") &&
        partialSuffixesByCaller.has(access.unit)
      ) {
        const expectedSuffixes = partialSuffixesByCaller.get(access.unit);
        const matchesAny =
          expectedSuffixes !== undefined &&
          [...expectedSuffixes].some((suffix) =>
            matchesPartialSuffix(access.target, suffix),
          );
        const isBareHole = /^\{[^}]+\}$/.test(access.target);
        if (!matchesAny && !isBareHole) {
          wrong.push(
            `extra ${formatTarget(access.verb, access.target)} on ${access.unit}`,
          );
        }
      }
      continue;
    }
    const target = access.target as string;
    const label =
      kind === "http"
        ? `${access.verb ?? "?"} ${target}`
        : formatTarget(access.verb, target);
    if (unknownCallers.has(access.unit)) {
      wrong.push(`fabricated ${label} on unknown caller ${access.unit}`);
      continue;
    }
    if (partialSuffixesByCaller.has(access.unit)) {
      wrong.push(`fabricated ${label} on partial caller ${access.unit}`);
      continue;
    }
    if (kind === "http" && access.verb === null) {
      if (!concreteTargetsByCaller.get(access.unit)?.has(target)) {
        wrong.push(`extra ? ${target} on ${access.unit}`);
      }
      continue;
    }
    const key = accessKey(access.unit, access.verb, target);
    if (!concreteKeys.has(key)) {
      wrong.push(`extra ${label} on ${access.unit}`);
    }
  }

  for (const item of concrete) {
    const onCaller = extracted.filter((access) => access.unit === item.caller);
    const label = formatTarget(item.verb, item.target);
    const highMatches = onCaller.filter(
      (access) =>
        isConfidentAccess(kind, access) &&
        access.verb === item.verb &&
        access.target === item.target,
    );
    const lowMatches =
      highMatches.length > 0
        ? []
        : onCaller.filter(
            (access) =>
              access.confidence !== "high" &&
              access.verb === item.verb &&
              access.target === item.target,
          );
    const matching = highMatches.length > 0 ? highMatches : lowMatches;
    const exact = highMatches.length > 0;
    const lowExact = lowMatches.length > 0;

    if (exact || lowExact) {
      if (item.payload !== undefined) {
        const expectedPayload = item.payload;
        const payloadMatched = matching.some((access) =>
          sameSortedList(access.payload, expectedPayload),
        );
        if (!payloadMatched) {
          const extraKeys = matching.flatMap((access) =>
            (access.payload ?? []).filter(
              (key) => !expectedPayload.includes(key),
            ),
          );
          if (extraKeys.length > 0) {
            wrong.push(
              `extra payload [${[...new Set(extraKeys)].sort().join(", ")}] on ${item.caller} ${label}`,
            );
          } else {
            inDoubt.push(`${item.caller} ${label} payload unread`);
          }
        }
      }
      if (item.filters !== undefined) {
        const expectedFilters = item.filters;
        const filtersMatched = matching.some((access) =>
          sameSortedList(access.filters, expectedFilters),
        );
        if (!filtersMatched) {
          const extraKeys = matching.flatMap((access) =>
            (access.filters ?? []).filter(
              (key) => !key.includes("{") && !expectedFilters.includes(key),
            ),
          );
          if (extraKeys.length > 0) {
            wrong.push(
              `extra filters [${[...new Set(extraKeys)].sort().join(", ")}] on ${item.caller} ${label}`,
            );
          } else {
            inDoubt.push(`${item.caller} ${label} filters unread`);
          }
        }
      }
      if (item.fields !== undefined) {
        const expectedFields = item.fields;
        const fieldsMatched = matching.some((access) =>
          sameSortedList(access.fields, expectedFields),
        );
        if (!fieldsMatched) {
          const extraFields = matching.flatMap((access) =>
            (access.fields ?? []).filter(
              (field) => !expectedFields.includes(field),
            ),
          );
          if (extraFields.length > 0) {
            wrong.push(
              `extra fields [${[...new Set(extraFields)].sort().join(", ")}] on ${item.caller} ${label}`,
            );
          } else {
            inDoubt.push(`${item.caller} ${label} fields unread`);
          }
        }
      }
      if (item.variables !== undefined) {
        const expectedVariables = item.variables;
        const variablesMatched = matching.some((access) =>
          sameSortedList(access.variables, expectedVariables),
        );
        if (!variablesMatched) {
          const extraVars = matching.flatMap((access) =>
            (access.variables ?? []).filter(
              (variable) => !expectedVariables.includes(variable),
            ),
          );
          if (extraVars.length > 0) {
            wrong.push(
              `extra variables [${[...new Set(extraVars)].sort().join(", ")}] on ${item.caller} ${label}`,
            );
          } else {
            inDoubt.push(`${item.caller} ${label} variables unread`);
          }
        }
      }
      if (
        kind === "http" ||
        kind === "queue" ||
        kind === "table" ||
        kind === "bucket" ||
        kind === "topic"
      ) {
        const question =
          kind === "http"
            ? `what calls ${item.verb} ${item.target}`
            : kind === "queue"
              ? queueAskQuestion(language, item.target)
              : kind === "table"
                ? tableAskQuestion(language, item.verb ?? "read", item.target)
                : kind === "bucket"
                  ? bucketAskQuestion(item.verb ?? "read", item.target)
                  : topicAskQuestion(item.target);
        const answer = askResults.get(question);
        if (answer !== undefined) {
          const units = answer.items
            .map((entry) =>
              entry.unit === undefined ? "" : normalizeUnitName(entry.unit),
            )
            .filter((name) => name !== "");
          if (!units.includes(item.caller)) {
            wrong.push(
              `ask "${question}" returned [${units.join(", ")}] instead of ${item.caller}`,
            );
          }
          const badHelper = units.find((name) => helperNames.has(name));
          if (badHelper !== undefined) {
            wrong.push(
              `ask "${question}" attributed request to helper ${badHelper}`,
            );
          }
        }
      }
      if (lowExact && item.mayBeUnread !== true) {
        inDoubt.push(`${item.caller} ${label} is low confidence`);
      }
      continue;
    }

    const unreadOnCaller = onCaller.some(
      (access) =>
        !isConcreteAccess(kind, access) &&
        (access.verb === null || access.verb === item.verb) &&
        (!hasFullTarget(access) || access.target === item.target),
    );
    if (unreadOnCaller) {
      if (item.mayBeUnread !== true) {
        inDoubt.push(`${item.caller} ${label} is unread`);
      }
      continue;
    }

    if (item.mayBeUnread === true) {
      silent.push(`${item.caller} ${label} silent`);
      continue;
    }

    missing.push(`${item.caller} ${label} missing`);
  }

  for (const item of partialItems) {
    const suffix = item.partialSuffix as string;
    const onCaller = extracted.filter((access) => access.unit === item.caller);
    const label = formatTarget(item.verb, `{*}${suffix}`);
    const exactPartial = onCaller.some(
      (access) =>
        access.confidence === "high" &&
        (access.verb === null || access.verb === item.verb) &&
        matchesPartialSuffix(access.target, suffix),
    );
    if (exactPartial) {
      continue;
    }
    const lowPartial = onCaller.some(
      (access) =>
        access.confidence !== "high" &&
        (access.verb === null || access.verb === item.verb) &&
        matchesPartialSuffix(access.target, suffix),
    );
    if (lowPartial) {
      inDoubt.push(`${item.caller} ${label} is low confidence`);
      continue;
    }
    const unreadOnCaller = onCaller.some(
      (access) =>
        !hasFullTarget(access) &&
        (access.verb === null || access.verb === item.verb),
    );
    if (unreadOnCaller) {
      inDoubt.push(`${item.caller} ${label} is unread`);
      continue;
    }
    missing.push(`${item.caller} ${label} missing`);
  }

  for (const item of unknownItems) {
    const onCaller = extracted.filter((access) => access.unit === item.caller);
    const hasUnread = onCaller.some((access) => !hasFullTarget(access));
    const hasWrong = onCaller.some(hasFullTarget);
    if (!hasUnread && !hasWrong) {
      missing.push(`unknown caller ${item.caller} missing`);
    }
  }

  if (wrong.length > 0) {
    wrong.sort();
    return {
      kind,
      caseName: spec.name,
      language,
      verdict: "wrong",
      detail: wrong.join("; "),
    };
  }
  if (silent.length > 0) {
    return {
      kind,
      caseName: spec.name,
      language,
      verdict: "silent",
      detail: silent.join("; "),
    };
  }
  if (missing.length > 0) {
    return {
      kind,
      caseName: spec.name,
      language,
      verdict: "missing",
      detail: missing.join("; "),
    };
  }
  if (inDoubt.length > 0) {
    return {
      kind,
      caseName: spec.name,
      language,
      verdict: "in doubt",
      detail: inDoubt.join("; "),
    };
  }
  return {
    kind,
    caseName: spec.name,
    language,
    verdict: "right",
    detail: "matched all recorded caller accesses",
  };
}

export function kindDir(kind: HelperKind): string {
  return path.join(HELPERS_DIR, kind);
}

export function caseDir(
  kind: HelperKind,
  caseName: string,
  language: HelperLanguage,
): string {
  return path.join(kindDir(kind), caseName, language);
}

export function readRecordedFile(
  kind: HelperKind,
  file = path.join(kindDir(kind), "recorded.json"),
): RecordedFile {
  return JSON.parse(fs.readFileSync(file, "utf8")) as RecordedFile;
}

export function readHelperBugs(
  kind: HelperKind,
  file = path.join(kindDir(kind), "bugs.json"),
): readonly HelperBugEntry[] {
  if (!fs.existsSync(file)) {
    return [];
  }
  return (JSON.parse(fs.readFileSync(file, "utf8")) as HelperBugsFile).bugs;
}

/**
 * Helper forms for route responses (status, body, or error) and job outcomes
 * (return value or raised error) across Express/BullMQ (TypeScript),
 * FastAPI/Celery (Python), and Rails/ActiveJob (Ruby).
 */
export type ResponseCaseSubject = "route" | "job";

export interface RouteProbe {
  readonly method: string;
  readonly path: string;
  readonly query?: string;
}

export interface JobProbe {
  readonly job: string;
  readonly args: readonly unknown[];
}

export interface ResponseHelperCaseSpec {
  readonly name: string;
  readonly subject: ResponseCaseSubject;
  readonly description: string;
  readonly recordBody?: true;
  readonly unknownStatusRoutes?: readonly string[];
  readonly routeProbes?: readonly RouteProbe[];
  readonly jobProbes?: readonly JobProbe[];
}

export const RESPONSE_HELPER_CASES: readonly ResponseHelperCaseSpec[] = [
  {
    name: "status-param",
    subject: "route",
    description: "Helper sends a response with a status code parameter.",
    routeProbes: [
      { method: "GET", path: "/orders" },
      { method: "GET", path: "/users" },
    ],
  },
  {
    name: "status-default",
    subject: "route",
    description:
      "Helper status parameter has a default that one route omits and another overrides.",
    routeProbes: [
      { method: "GET", path: "/orders" },
      { method: "GET", path: "/users" },
    ],
  },
  {
    name: "status-object",
    subject: "route",
    description: "Helper reads the status code from an options object.",
    routeProbes: [
      { method: "GET", path: "/orders" },
      { method: "GET", path: "/users" },
    ],
  },
  {
    name: "status-chained",
    subject: "route",
    description: "Two helpers in a row forwarding a status code.",
    routeProbes: [
      { method: "GET", path: "/orders" },
      { method: "GET", path: "/users" },
    ],
  },
  {
    name: "status-imported",
    subject: "route",
    description:
      "Status-sending helper is defined in another file and imported.",
    routeProbes: [
      { method: "GET", path: "/orders" },
      { method: "GET", path: "/users" },
    ],
  },
  {
    name: "status-set-before-send",
    subject: "route",
    description:
      "Helper sets the response status and returns while the route sends the body.",
    routeProbes: [
      { method: "GET", path: "/orders" },
      { method: "GET", path: "/users" },
    ],
  },
  {
    name: "status-conditional",
    subject: "route",
    description:
      "Route chooses between two status codes with a conditional before calling the helper.",
    routeProbes: [
      { method: "GET", path: "/orders", query: "active=1" },
      { method: "GET", path: "/orders", query: "active=0" },
      { method: "GET", path: "/users", query: "active=1" },
      { method: "GET", path: "/users", query: "active=0" },
    ],
  },
  {
    name: "status-unknown",
    subject: "route",
    description:
      "One route passes a literal status while another passes a runtime query parameter.",
    unknownStatusRoutes: ["GET /dynamic"],
    routeProbes: [
      { method: "GET", path: "/orders" },
      { method: "GET", path: "/dynamic", query: "code=418" },
    ],
  },
  {
    name: "body-helper",
    subject: "route",
    description:
      "Helper builds and returns a response body record that the route sends.",
    recordBody: true,
    routeProbes: [
      { method: "GET", path: "/orders" },
      { method: "GET", path: "/users" },
    ],
  },
  {
    name: "body-and-status",
    subject: "route",
    description: "Helper takes both status and body kind and sends the reply.",
    recordBody: true,
    routeProbes: [
      { method: "GET", path: "/orders" },
      { method: "GET", path: "/users" },
    ],
  },
  {
    name: "raise-helper",
    subject: "route",
    description:
      "Helper raises a route error mapped to a status code based on an argument.",
    routeProbes: [
      { method: "GET", path: "/orders", query: "fail=0" },
      { method: "GET", path: "/orders", query: "fail=1" },
      { method: "GET", path: "/users", query: "fail=0" },
      { method: "GET", path: "/users", query: "fail=1" },
    ],
  },
  {
    name: "raise-param",
    subject: "route",
    description:
      "Helper raises an error object or class passed by the route as a parameter.",
    routeProbes: [
      { method: "GET", path: "/orders", query: "fail=0" },
      { method: "GET", path: "/orders", query: "fail=1" },
      { method: "GET", path: "/users", query: "fail=0" },
      { method: "GET", path: "/users", query: "fail=1" },
    ],
  },
  {
    name: "job-raise-helper",
    subject: "job",
    description: "Job calls a helper that raises an error class by kind.",
    jobProbes: [
      { job: "processOrders", args: [false] },
      { job: "processOrders", args: [true] },
      { job: "processUsers", args: [false] },
      { job: "processUsers", args: [true] },
    ],
  },
  {
    name: "job-raise-param",
    subject: "job",
    description:
      "Job calls a helper that raises an error instance or class passed as a parameter.",
    jobProbes: [
      { job: "processOrders", args: [false] },
      { job: "processOrders", args: [true] },
      { job: "processUsers", args: [false] },
      { job: "processUsers", args: [true] },
    ],
  },
  {
    name: "job-raise-imported",
    subject: "job",
    description: "Job calls a raising helper defined in another file.",
    jobProbes: [
      { job: "processOrders", args: [false] },
      { job: "processOrders", args: [true] },
      { job: "processUsers", args: [false] },
      { job: "processUsers", args: [true] },
    ],
  },
  {
    name: "job-return-helper",
    subject: "job",
    description:
      "Job returns a structured value built by a helper (checked where the library records return values).",
    recordBody: true,
    jobProbes: [
      { job: "processOrders", args: [] },
      { job: "processUsers", args: [] },
    ],
  },
];

export interface RecordedRouteOutcome {
  readonly method: string;
  readonly path: string;
  readonly statuses: readonly number[];
  readonly unknownStatus?: true;
  readonly body?: Readonly<Record<string, readonly string[]>>;
}

export interface RecordedJobOutcome {
  readonly job: string;
  readonly ends: readonly string[];
  readonly returnBody?: Readonly<Record<string, readonly string[]>>;
}

export interface RecordedResponseCase {
  readonly routes?: readonly RecordedRouteOutcome[];
  readonly jobs?: readonly RecordedJobOutcome[];
}

export type ResponseRecordedFile = Record<
  string,
  Record<HelperLanguage, RecordedResponseCase>
>;

export interface ExtractedRouteOutcome {
  readonly method: string;
  readonly path: string;
  readonly statuses: readonly Status[];
  readonly body: Readonly<Record<string, readonly string[]>>;
  readonly hasUnreadBody: boolean;
}

export interface ExtractedJobOutcome {
  readonly job: string;
  readonly ends: readonly string[];
  readonly returnBody: Readonly<Record<string, readonly string[]>>;
  readonly hasUnreadReturn: boolean;
}

export interface ExtractedResponseOutcomes {
  readonly routes: readonly ExtractedRouteOutcome[];
  readonly jobs: readonly ExtractedJobOutcome[];
}

export interface ResponseGradeResult {
  readonly caseName: string;
  readonly language: HelperLanguage;
  readonly verdict: Verdict;
  readonly detail: string;
}

export function responseDir(): string {
  return path.join(HELPERS_DIR, "response");
}

export function responseCaseDir(
  caseName: string,
  language: HelperLanguage,
): string {
  return path.join(responseDir(), caseName, language);
}

export function responseRunnerFor(
  subject: ResponseCaseSubject,
  language: HelperLanguage,
): LanguageRunner {
  if (subject === "route") {
    if (language === "typescript") {
      return { lang: "typescript", packs: ["express"] };
    }
    if (language === "python") {
      return { lang: "python", packs: ["fastapi"] };
    }
    return { lang: "ruby", packs: ["rails"] };
  }
  if (language === "typescript") {
    return { lang: "typescript", packs: ["bullmq"] };
  }
  if (language === "python") {
    return { lang: "python", packs: ["celery"] };
  }
  return { lang: "ruby", packs: ["activejob"] };
}

export function normalizeJobChannel(channel: string): string {
  const withoutPrefix = channel.includes(".")
    ? (channel.split(".").at(-1) ?? channel)
    : channel;
  const withoutSuffix = withoutPrefix.replace(/Job$/, "");
  const camel = withoutSuffix.replace(
    /[-_]+([a-zA-Z0-9])/g,
    (_, next: string) => next.toUpperCase(),
  );
  return camel.length === 0
    ? camel
    : camel.charAt(0).toLowerCase() + camel.slice(1);
}

function mergeRecordBody(
  target: Map<string, string[]>,
  shape: TypeShape | null | undefined,
): boolean {
  if (shape === null || shape === undefined) {
    return true;
  }
  if (shape.type === "record") {
    for (const [field, fieldShape] of Object.entries(shape.properties)) {
      target.set(
        field,
        sortedSet([...(target.get(field) ?? []), ...valueWords(fieldShape)]),
      );
    }
    return false;
  }
  return true;
}

export function extractResponseOutcomes(
  summaries: readonly BehavioralSummary[],
): ExtractedResponseOutcomes {
  const routesByKey = new Map<
    string,
    {
      method: string;
      path: string;
      statuses: Status[];
      body: Map<string, string[]>;
      hasUnreadBody: boolean;
    }
  >();
  const jobsByName = new Map<
    string,
    {
      job: string;
      ends: string[];
      returnBody: Map<string, string[]>;
      hasUnreadReturn: boolean;
    }
  >();

  for (const summary of summaries) {
    const semantics = summary.identity.boundaryBinding?.semantics;
    if (semantics?.name === "rest" && summary.kind === "handler") {
      const method = semantics.method?.toUpperCase();
      const routePath = semantics.path;
      if (
        method === undefined ||
        routePath === undefined ||
        routePath === null
      ) {
        continue;
      }
      const key = `${method} ${routePath}`;
      let entry = routesByKey.get(key);
      if (entry === undefined) {
        entry = {
          method,
          path: routePath,
          statuses: [],
          body: new Map(),
          hasUnreadBody: false,
        };
        routesByKey.set(key, entry);
      }
      for (const transition of summary.transitions) {
        if (transition.output.type !== "response") {
          continue;
        }
        const code = transition.output.statusCode;
        if (code?.type === "literal" && typeof code.value === "number") {
          entry.statuses.push(code.value);
        } else {
          entry.statuses.push("unread");
        }
        if (mergeRecordBody(entry.body, transition.output.body)) {
          entry.hasUnreadBody = true;
        }
      }
      continue;
    }

    if (
      semantics?.name === "message-bus" &&
      summary.kind === "consumer" &&
      semantics.channel !== undefined &&
      semantics.channel !== null
    ) {
      const job = normalizeJobChannel(semantics.channel);
      let entry = jobsByName.get(job);
      if (entry === undefined) {
        entry = {
          job,
          ends: [],
          returnBody: new Map(),
          hasUnreadReturn: false,
        };
        jobsByName.set(job, entry);
      }
      for (const transition of summary.transitions) {
        if (transition.output.type === "throw") {
          entry.ends.push(
            `raises ${transition.output.exceptionType ?? "unread"}`,
          );
        } else if (transition.output.type === "return") {
          entry.ends.push("returns");
          if (mergeRecordBody(entry.returnBody, transition.output.value)) {
            entry.hasUnreadReturn = true;
          }
        }
      }
    }
  }

  return {
    routes: [...routesByKey.values()]
      .sort((a, b) =>
        `${a.method} ${a.path}`.localeCompare(`${b.method} ${b.path}`),
      )
      .map((entry) => ({
        method: entry.method,
        path: entry.path,
        statuses: sortedSet(entry.statuses),
        body: Object.fromEntries(entry.body),
        hasUnreadBody: entry.hasUnreadBody,
      })),
    jobs: [...jobsByName.values()]
      .sort((a, b) => a.job.localeCompare(b.job))
      .map((entry) => ({
        job: entry.job,
        ends: sortedSet(entry.ends),
        returnBody: Object.fromEntries(entry.returnBody),
        hasUnreadReturn: entry.hasUnreadReturn,
      })),
  };
}

const GENERAL_VALUE_WORDS = new Set([
  "text",
  "number",
  "boolean",
  "record",
  "list",
  "unread",
]);

function gradeRecordBody(
  owner: string,
  prefix: string,
  expected: Readonly<Record<string, readonly string[]>>,
  actual: Readonly<Record<string, readonly string[]>>,
  hasUnread: boolean,
  wrong: string[],
  missing: string[],
  inDoubt: string[],
): void {
  for (const field of Object.keys(actual).sort()) {
    if (!(field in expected)) {
      wrong.push(`extra ${prefix}.${field} on ${owner}`);
    }
  }
  for (const field of Object.keys(expected).sort()) {
    const expectedValues = expected[field] ?? [];
    const actualValues = actual[field];
    if (actualValues === undefined || actualValues.length === 0) {
      if (hasUnread) {
        inDoubt.push(`${owner} ${prefix}.${field} is unread`);
      } else {
        missing.push(`${owner} ${prefix}.${field} missing`);
      }
      continue;
    }
    const extraLiterals = actualValues.filter(
      (value) =>
        !expectedValues.includes(value) && !GENERAL_VALUE_WORDS.has(value),
    );
    if (extraLiterals.length > 0) {
      wrong.push(
        `extra ${prefix}.${field} [${extraLiterals.join(", ")}] on ${owner}`,
      );
      continue;
    }
    const generalWords = actualValues.filter(
      (value) =>
        !expectedValues.includes(value) && GENERAL_VALUE_WORDS.has(value),
    );
    const missingValues = expectedValues.filter(
      (value) => !actualValues.includes(value),
    );
    if (missingValues.length > 0) {
      if (generalWords.length > 0) {
        inDoubt.push(
          `${owner} ${prefix}.${field} is ${generalWords.join("/")}`,
        );
      } else {
        missing.push(
          `${owner} ${prefix}.${field} missing [${missingValues.join(", ")}]`,
        );
      }
    }
  }
}

export function gradeResponseCase(
  spec: ResponseHelperCaseSpec,
  language: HelperLanguage,
  recorded: RecordedResponseCase,
  extracted: ExtractedResponseOutcomes,
): ResponseGradeResult {
  const wrong: string[] = [];
  const missing: string[] = [];
  const inDoubt: string[] = [];

  const expectedRoutes = recorded.routes ?? [];
  const extractedRouteMap = new Map(
    extracted.routes.map((route) => [`${route.method} ${route.path}`, route]),
  );
  const expectedRouteKeys = new Set(
    expectedRoutes.map((route) => `${route.method} ${route.path}`),
  );

  for (const route of extracted.routes) {
    const key = `${route.method} ${route.path}`;
    if (!expectedRouteKeys.has(key)) {
      wrong.push(`extra route ${key}`);
    }
  }

  for (const expected of expectedRoutes) {
    const key = `${expected.method} ${expected.path}`;
    const actual = extractedRouteMap.get(key);
    if (actual === undefined) {
      missing.push(`${key} missing`);
      continue;
    }
    const concreteStatuses = actual.statuses.filter(
      (status): status is number => typeof status === "number",
    );
    const hasUnreadStatus = actual.statuses.includes("unread");

    if (expected.unknownStatus === true) {
      for (const status of concreteStatuses) {
        wrong.push(`fabricated status ${status} on ${key}`);
      }
      if (concreteStatuses.length === 0 && !hasUnreadStatus) {
        missing.push(`unknown status on ${key} missing`);
      }
    } else {
      for (const status of concreteStatuses) {
        if (!expected.statuses.includes(status)) {
          wrong.push(`extra status ${status} on ${key}`);
        }
      }
      for (const status of expected.statuses) {
        if (!concreteStatuses.includes(status)) {
          if (hasUnreadStatus) {
            inDoubt.push(`${key} status ${status} is unread`);
          } else {
            missing.push(`${key} status ${status} missing`);
          }
        }
      }
    }

    if (expected.body !== undefined) {
      gradeRecordBody(
        key,
        "body",
        expected.body,
        actual.body,
        actual.hasUnreadBody,
        wrong,
        missing,
        inDoubt,
      );
    }
  }

  const expectedJobs = recorded.jobs ?? [];
  const extractedJobMap = new Map(extracted.jobs.map((job) => [job.job, job]));
  const expectedJobNames = new Set(expectedJobs.map((job) => job.job));

  for (const job of extracted.jobs) {
    if (!expectedJobNames.has(job.job)) {
      wrong.push(`extra job ${job.job}`);
    }
  }

  for (const expected of expectedJobs) {
    const actual = extractedJobMap.get(expected.job);
    if (actual === undefined) {
      missing.push(`job ${expected.job} missing`);
      continue;
    }
    const hasUnreadRaise = actual.ends.includes("raises unread");
    for (const end of actual.ends) {
      if (end !== "raises unread" && !expected.ends.includes(end)) {
        wrong.push(`extra ${end} on ${expected.job}`);
      }
    }
    for (const end of expected.ends) {
      if (!actual.ends.includes(end)) {
        if (end.startsWith("raises ") && hasUnreadRaise) {
          inDoubt.push(`${expected.job} ${end} is unread`);
        } else {
          missing.push(`${expected.job} ${end} missing`);
        }
      }
    }
    if (expected.returnBody !== undefined) {
      gradeRecordBody(
        expected.job,
        "return",
        expected.returnBody,
        actual.returnBody,
        actual.hasUnreadReturn,
        wrong,
        missing,
        inDoubt,
      );
    }
  }

  if (wrong.length > 0) {
    wrong.sort();
    return {
      caseName: spec.name,
      language,
      verdict: "wrong",
      detail: wrong.join("; "),
    };
  }
  if (missing.length > 0) {
    return {
      caseName: spec.name,
      language,
      verdict: "missing",
      detail: missing.join("; "),
    };
  }
  if (inDoubt.length > 0) {
    return {
      caseName: spec.name,
      language,
      verdict: "in doubt",
      detail: inDoubt.join("; "),
    };
  }
  return {
    caseName: spec.name,
    language,
    verdict: "right",
    detail: "matched all recorded outcomes",
  };
}

export function readResponseRecordedFile(
  file = path.join(responseDir(), "recorded.json"),
): ResponseRecordedFile {
  return JSON.parse(fs.readFileSync(file, "utf8")) as ResponseRecordedFile;
}

export function readResponseBugs(
  file = path.join(responseDir(), "bugs.json"),
): readonly HelperBugEntry[] {
  if (!fs.existsSync(file)) {
    return [];
  }
  return (JSON.parse(fs.readFileSync(file, "utf8")) as HelperBugsFile).bugs;
}
