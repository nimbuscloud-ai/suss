/**
 * S3 bucket and key-prefix helper forms (`@aws-sdk/client-s3` in TypeScript).
 * Python and Ruby are omitted because suss has no S3 or bucket pack for them
 * yet.
 */

import { extractStorageAccesses } from "./shared.js";

import type {
  ExpectedAccess,
  HelperCaseSpec,
  HelperKindSpec,
} from "./shared.js";

export const S3_RECORD_PORT = 18769;

export interface RecordedBucketAccess {
  readonly caller: string;
  readonly access: "read" | "write";
  readonly bucket: string;
  readonly prefixes?: readonly string[];
  readonly partialSuffix?: string;
  readonly unknown?: true;
  readonly mayBeUnread?: true;
}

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
  {
    name: "one-write-unread",
    description:
      "Bucket name starts as a literal and an if branch overwrites it with an unread parameter.",
    helpers: [],
    invocations: [
      { caller: "orders" },
      { caller: "orders", args: ["runtime-bucket"], unknown: true },
    ],
  },
];

function normalizeBucketRecorded(
  entries: readonly RecordedBucketAccess[],
): ExpectedAccess[] {
  return entries.map((entry) => ({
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

export const bucketKindSpec: HelperKindSpec<RecordedBucketAccess> = {
  kind: "bucket",
  languages: ["typescript"],
  runners: {
    typescript: { lang: "typescript", packs: ["aws-s3", "node"] },
  },
  cases: BUCKET_HELPER_CASES,
  requiresVerb: true,
  normalizeRecorded: normalizeBucketRecorded,
  extractAccesses: extractStorageAccesses,
  askQuestion: (_language, verb, target) =>
    `what ${verb === "write" ? "writes" : "reads"} s3:${target}`,
};
