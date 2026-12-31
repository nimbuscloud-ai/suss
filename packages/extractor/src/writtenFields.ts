/**
 * Drops response field reads that the function itself already set on the
 * response object before the read runs:
 *
 *   body.localTag = 1;
 *   return [body.title, body.localTag];
 *
 * Every adapter resolves writes to response paths the same way it resolves
 * reads, and supplies the language-specific syntax (`UnitSyntax<N>`).
 * When a write may have run before the read (earlier statement, earlier
 * branch, shared loop, or deferred callback/block), the read is not treated
 * as a read of the provider's response.
 */

import type { PlaceInResponse } from "./responseReads.js";
import type { WrittenRead } from "./testedReads.js";

/** A raw field write found in an adapter's AST before path resolution. */
export interface RawFieldWrite<N> {
  /** The assignment expression or mutating call that writes the field(s). */
  readonly node: N;
  /** The base object being written to (resolved via `placesOf`). */
  readonly target: N;
  /** One or more relative member chains written onto `target`. */
  readonly segments: readonly (readonly string[])[];
  /**
   * True when the write only fills a missing field (`??=`, `||=`,
   * `setdefault`), so it covers that exact field without replacing nested
   * fields inside an object the provider sent. False when it overwrites
   * the field (`=`, `Object.assign`, `update`, `merge!`, `store`), which
   * also covers nested reads under it.
   */
  readonly onlyWhenMissing?: boolean;
}

/** A write that sets one or more fields on the response object. */
export interface FieldWrite<N> {
  /** The assignment expression or mutating call that writes the field(s). */
  readonly node: N;
  /** The response paths written, e.g. `["json", "localTag"]`. */
  readonly paths: readonly PlaceInResponse[];
  readonly onlyWhenMissing?: boolean;
}

/** How one language's AST represents parent links, source spans, loops, and deferred blocks. */
export interface UnitSyntax<N> {
  parentOf(node: N): N | null;
  /** One id per node, since two reads of a tree can give two objects. */
  idOf(node: N): unknown;
  startOf(node: N): number;
  endOf(node: N): number;
  isLoop(node: N): boolean;
  /** A callback or block, which can run later than where it's written. */
  runsLater(node: N): boolean;
}

/** Resolve raw AST writes against `placesOf`, dropping writes to objects outside the response. */
export function resolvedFieldWrites<N>(
  writes: readonly RawFieldWrite<N>[],
  placesOf: (target: N) => readonly PlaceInResponse[],
): FieldWrite<N>[] {
  return writes.flatMap((write) => {
    const paths = placesOf(write.target).flatMap((place) =>
      write.segments.map((segs) => [...place, ...segs]),
    );
    return paths.length === 0
      ? []
      : [
          {
            node: write.node,
            paths,
            onlyWhenMissing: write.onlyWhenMissing === true,
          },
        ];
  });
}

/**
 * True when `write` may have already finished before `read` runs inside `root`.
 *
 * A read inside the write itself (such as the right-hand side of
 * `body.x = body.x + 1`) runs before the write completes. Otherwise a write
 * may precede a read when it finishes earlier in source order, shares an
 * enclosing loop with the read, or when the read sits inside a callback/block
 * that does not enclose the write.
 */
export function canRunBefore<N>(
  syntax: UnitSyntax<N>,
  root: N,
  write: N,
  read: N,
): boolean {
  if (
    syntax.startOf(read) >= syntax.startOf(write) &&
    syntax.endOf(read) <= syntax.endOf(write)
  ) {
    return false;
  }
  return (
    syntax.endOf(write) <= syntax.startOf(read) ||
    shareLoop(syntax, root, write, read) ||
    inDifferentDeferredBlock(syntax, root, read, write)
  );
}

/**
 * Filter out reads of fields that the unit itself may have set before the
 * read runs. Reads at or above `bodyDepth` (the response or body object
 * itself) are never dropped.
 */
export function withoutFieldsSetBefore<N, R extends WrittenRead<N>>(
  reads: readonly R[],
  writes: readonly FieldWrite<N>[],
  syntax: UnitSyntax<N>,
  root: N,
  bodyDepth: number,
): R[] {
  if (writes.length === 0) {
    return [...reads];
  }
  return reads.filter((one) => {
    const readPath = one.read.path;
    if (readPath.length <= bodyDepth) {
      return true;
    }
    return !writes.some(
      (write) =>
        canRunBefore(syntax, root, write.node, one.node) &&
        write.paths.some(
          (written) =>
            written.length > bodyDepth &&
            coversPath(written, readPath, write.onlyWhenMissing === true),
        ),
    );
  });
}

function loopsAround<N>(syntax: UnitSyntax<N>, root: N, node: N): Set<unknown> {
  const rootId = syntax.idOf(root);
  const loops = new Set<unknown>();
  let current = syntax.parentOf(node);
  while (current !== null && syntax.idOf(current) !== rootId) {
    if (syntax.isLoop(current)) {
      loops.add(syntax.idOf(current));
    }
    current = syntax.parentOf(current);
  }
  return loops;
}

function shareLoop<N>(
  syntax: UnitSyntax<N>,
  root: N,
  write: N,
  read: N,
): boolean {
  const writeLoops = loopsAround(syntax, root, write);
  if (writeLoops.size === 0) {
    return false;
  }
  for (const loop of loopsAround(syntax, root, read)) {
    if (writeLoops.has(loop)) {
      return true;
    }
  }
  return false;
}

function enclosingDeferredBlock<N>(
  syntax: UnitSyntax<N>,
  root: N,
  node: N,
): unknown | null {
  const rootId = syntax.idOf(root);
  let current = syntax.parentOf(node);
  while (current !== null && syntax.idOf(current) !== rootId) {
    if (syntax.runsLater(current)) {
      return syntax.idOf(current);
    }
    current = syntax.parentOf(current);
  }
  return null;
}

function inDifferentDeferredBlock<N>(
  syntax: UnitSyntax<N>,
  root: N,
  read: N,
  write: N,
): boolean {
  const readBlock = enclosingDeferredBlock(syntax, root, read);
  return (
    readBlock !== null &&
    readBlock !== enclosingDeferredBlock(syntax, root, write)
  );
}

function coversPath(
  written: readonly string[],
  read: readonly string[],
  exactOnly: boolean,
): boolean {
  if (
    exactOnly ? written.length !== read.length : written.length > read.length
  ) {
    return false;
  }
  return written.every((segment, index) => read[index] === segment);
}
