/**
 * The tasks a Rust function starts without waiting for them: a future
 * passed to `tokio::spawn`, or a closure passed to `std::thread::spawn`.
 * They run outside the request or the job the function serves, so their
 * calls are not effects of the function's paths. The lowering reads the
 * spawn as an ordinary call and the task as a function of its own. A
 * caller that discovers units can make each task a unit of its own.
 */

import { lastSegmentOf, originsOf } from "./nameReading.js";
import { ownNodesOfType } from "./syntax.js";

import type { RustNode } from "../parser.js";
import type { NameReading } from "./nameReading.js";

export interface SpawnedCall {
  /** The call that starts the task. */
  readonly call: RustNode;
  /** The `async` block or the closure passed, or null when the task is a call or a variable. */
  readonly task: RustNode | null;
}

/** The functions that start a task, by the module and name the facts give for them. */
const SPAWNERS: ReadonlySet<string> = new Set([
  "tokio spawn",
  "tokio::task spawn",
  "tokio::task spawn_local",
  "tokio::task spawn_blocking",
  "std::thread spawn",
  "async_std::task spawn",
  "async_std::task spawn_local",
  "actix_rt spawn",
  "actix_web::rt spawn",
]);

/**
 * The last segments a spawn function is written with. Only a callee
 * ending in one is asked about, since asking about every callee runs the
 * rules once per call, so a spawn renamed by `use .. as` is not read.
 */
export const SPAWN_NAMES: ReadonlySet<string> = new Set(
  [...SPAWNERS].map((spawner) => spawner.split(" ")[1] ?? ""),
);

const CALLS: ReadonlySet<string> = new Set(["call_expression"]);

const PATHS: ReadonlySet<string> = new Set(["identifier", "scoped_identifier"]);

const TASKS: ReadonlySet<string> = new Set([
  "async_block",
  "closure_expression",
]);

function startsTask(call: RustNode, reading: NameReading): boolean {
  const callee = call.childForFieldName("function");
  return (
    callee !== null &&
    PATHS.has(callee.type) &&
    SPAWN_NAMES.has(lastSegmentOf(callee)) &&
    originsOf(reading, callee).some((origin) =>
      SPAWNERS.has(`${origin.module} ${origin.name}`),
    )
  );
}

/** Every task `fn`'s own body starts, in source order. */
export function spawnedCallsOf(
  fn: RustNode,
  reading: NameReading,
): SpawnedCall[] {
  return ownNodesOfType(fn, CALLS).flatMap((call) => {
    if (!startsTask(call, reading)) {
      return [];
    }
    const [first] = (
      call.childForFieldName("arguments")?.namedChildren ?? []
    ).filter((argument) => argument.type !== "line_comment");
    const task = first !== undefined && TASKS.has(first.type) ? first : null;
    return [{ call, task }];
  });
}

/** The spawned task a node runs in, or null when it runs on the path. */
export function spawnedCallAt(
  node: RustNode,
  spawned: readonly SpawnedCall[],
): SpawnedCall | null {
  return (
    spawned.find(
      (one) =>
        one.task !== null &&
        one.task.tree === node.tree &&
        node.startIndex >= one.task.startIndex &&
        node.endIndex <= one.task.endIndex,
    ) ?? null
  );
}
