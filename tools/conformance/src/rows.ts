/**
 * The rows a copy is compared by. Each row says one thing about the app
 * in words that do not depend on the language: a route and what it
 * returns, a client call and what it handles, a store access, an
 * environment read, a finding `check` reports, or the answer to one
 * `suss ask` question. Fact keys, file offsets and summary ids differ by
 * language on purpose, so no row has one.
 */

export type Status = number | "unread";

export type ResolverOutcome = "error" | "null" | "unread" | "value";

export interface RouteRow {
  kind: "route";
  method: string;
  path: string;
  statuses: Status[];
  // A framework app leaves out the columns below, because a response from
  // the running app doesn't show them.
  bodyRequired?: string[];
  /** The fields the handler reads off each part of the request, by the part's name in the summary. */
  requestRead?: Record<string, string[]>;
  responds?: Record<string, string[]>;
  /** What a library in front of the route may send, where the code doesn't say. */
  mayAlso?: Status[];
}

/** What one field of a route's response can be. Only an app that lists these rows is compared by them. */
export interface BodyRow {
  kind: "body";
  method: string;
  path: string;
  field: string;
  /** Over every response of the route: a literal as JSON, and anything else as the word for the kind of value it is. */
  values: string[];
}

export interface ClientRow {
  kind: "client";
  unit: string;
  method: string;
  path: string;
  handles: number[];
  reads: string[];
  when: "always" | "branch";
}

/** A route of a framework app that suss reads at least one client call to. */
export interface CallRow {
  kind: "call";
  method: string;
  path: string;
}

export interface ResolverRow {
  kind: "resolver";
  type: string;
  field: string;
  args: string[];
  /** Left out when no probe request covered this field. */
  outcomes?: ResolverOutcome[];
  /** Error messages thrown by the resolver, left out when no error occurred or when unprobed. */
  errors?: string[];
  /** Concrete GraphQL object type names (`__typename`) returned when a probe selects `__typename`. */
  types?: string[];
}

/** A root GraphQL field that suss reads at least one client operation selecting. */
export interface OperationRow {
  kind: "operation";
  type: string;
  field: string;
}

export interface SendRow {
  kind: "send";
  messageBus: string;
  producer: string;
  channel: string;
  /** Routing key or job name when distinct from the channel. */
  job?: string;
  /** Payload field names, or `$0`, `$1` for positional arguments. */
  payload: string[];
  /** Whether the unit sends the job each time it runs. Store apps alone have this. */
  sent?: "always" | "sometimes";
}

export interface WorkerRow {
  kind: "worker";
  messageBus: string;
  channel: string;
  handler: string;
  /** Payload field names, or `$0`, `$1` for positional arguments. */
  receives: string[];
}

/** A worker that uses what another job returned, the way a client reads a response's body. */
export interface ResultRow {
  kind: "result";
  messageBus: string;
  /** The worker's own channel. */
  channel: string;
  /** The channel of the job that returned the result. */
  from: string;
  /** The fields of what that job returned. */
  fields: string[];
}

export interface StoreRow {
  kind: "store";
  system: string;
  table: string;
  access: string;
  columns: string[];
}

/** What one unit of a store app does to one table. */
export interface AccessRow {
  kind: "access";
  unit: string;
  table: string;
  access: "read" | "write";
  /** The columns a write sets or a read asks for. Empty when a read takes the whole row. */
  columns: string[];
  filters: string[];
  /** How often a write is still there after the unit ran. Left out for a read. */
  kept?: "always" | "sometimes" | "never";
}

/** How a unit of a store app can end: `returns`, or `raises` and the error's class. */
export interface EndRow {
  kind: "end";
  unit: string;
  ends: string[];
}

/** What a job library does when a job raises an error of one class. */
export interface FailureRow {
  kind: "failure";
  unit: string;
  error: string;
  /** How often the job ran, the first time included. */
  runs: number;
  /** `fails` when the library counts the job as failed, and `dropped` when it forgets the error. */
  outcome: "fails" | "dropped";
}

export interface EnvRow {
  kind: "env";
  name: string;
  read: "required" | "defaulted";
  default?: string | number | boolean;
}

export interface FindingRow {
  kind: "finding";
  /** Which copy of the client the finding's consumer side is in. */
  from: "client" | "mismatch";
  finding: string;
  boundary: string;
  severity: string;
  confidence?: string;
  field?: string;
  /** The client function, in a framework app, where several functions can call one route. */
  unit?: string;
  /** The statuses the finding is about, in a framework app. */
  statuses?: Status[];
}

export interface AskRow {
  kind: "ask";
  question: string;
  units: number;
  kinds: string[];
}

export type ConformanceRow =
  | RouteRow
  | BodyRow
  | ClientRow
  | CallRow
  | ResolverRow
  | OperationRow
  | SendRow
  | WorkerRow
  | ResultRow
  | StoreRow
  | AccessRow
  | EndRow
  | FailureRow
  | EnvRow
  | FindingRow
  | AskRow;

type RowKind = ConformanceRow["kind"];

type KeyOf = {
  [K in RowKind]: (row: Extract<ConformanceRow, { kind: K }>) => string;
};

function findingKey(row: FindingRow): string {
  const client = row.from === "mismatch" ? "mismatch client" : "client";
  return [
    `finding ${row.finding} on ${row.boundary} from the ${client}`,
    ...(row.unit === undefined ? [] : [`in ${row.unit}`]),
    ...(row.field === undefined ? [] : [`reading ${row.field}`]),
    ...(row.statuses === undefined
      ? []
      : [`about status ${row.statuses.join(", ")}`]),
  ].join(" ");
}

/** What tells two rows of one kind apart. Every other column is compared. */
const KEY_OF: KeyOf = {
  route: (row) => `route ${row.method} ${row.path}`,
  body: (row) => `body ${row.method} ${row.path} ${row.field}`,
  client: (row) => `client ${row.unit} ${row.method} ${row.path}`,
  call: (row) => `call ${row.method} ${row.path}`,
  resolver: (row) => `resolver ${row.type}.${row.field}`,
  operation: (row) => `operation ${row.type}.${row.field}`,
  send: (row) =>
    `send ${row.messageBus} ${row.producer} ${row.channel}${row.job === undefined ? "" : ` ${row.job}`}`,
  worker: (row) => `worker ${row.messageBus} ${row.channel} ${row.handler}`,
  result: (row) => `result ${row.messageBus} ${row.channel} ${row.from}`,
  store: (row) => `store ${row.system}:${row.table} ${row.access}`,
  access: (row) => `access ${row.unit} ${row.access} ${row.table}`,
  end: (row) => `end ${row.unit}`,
  failure: (row) => `failure ${row.unit} ${row.error}`,
  env: (row) => `env ${row.name}`,
  finding: findingKey,
  ask: (row) => `ask "${row.question}"`,
};

export function rowKey(row: ConformanceRow): string {
  return (KEY_OF[row.kind] as (row: ConformanceRow) => string)(row);
}

function inOrder<T extends string | number>(a: T, b: T): number {
  if (typeof a !== typeof b) {
    return typeof a === "number" ? -1 : 1;
  }

  if (a === b) {
    return 0;
  }

  return a < b ? -1 : 1;
}

/** Sorted, deduplicated, numbers before words. */
export function sortedSet<T extends string | number>(values: Iterable<T>): T[] {
  return [...new Set(values)].sort(inOrder);
}

/** Rows in one order, so two lists compare and print the same way every run. */
export function sortedRows(rows: readonly ConformanceRow[]): ConformanceRow[] {
  return [...rows].sort((a, b) => inOrder(rowKey(a), rowKey(b)));
}
