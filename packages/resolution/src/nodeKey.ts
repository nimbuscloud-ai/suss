/**
 * The tree-sitter adapters key a node by its file and byte span,
 * `file:start-end`. This finds the node a key refers to again, for an
 * evaluator that gets a key back from the facts and needs the syntax.
 */

/** What a tree-sitter node offers for finding it by span again. */
export interface SpannedNode<N> {
  readonly type: string;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly parent: N | null;
  descendantForIndex(start: number, end: number): N | null;
}

const KEYS_EVERY_TYPE: ReadonlySet<string> = new Set();

const SPAN_KEY = /^(.*):(\d+)-(\d+)$/;

/** The file a node key is in, or null for a key that is not a node. */
export function spanFileOf(key: string): string | null {
  return key.match(SPAN_KEY)?.[1] ?? null;
}

/** Where a node key's node is written. */
export interface KeySpan {
  readonly file: string;
  readonly start: number;
  readonly end: number;
}

/** The file and byte span of a node key, or null for a key that is not a node. */
export function spanOfKey(key: string): KeySpan | null {
  const span = key.match(SPAN_KEY);
  return span === null
    ? null
    : {
        file: span[1] as string,
        start: Number(span[2]),
        end: Number(span[3]),
      };
}

/**
 * Orders node keys the way a walk down the tree reaches their nodes: by
 * where each starts, and a node around another before it. Two nodes at
 * the same place in different files go by file, and a key that is not a
 * node comes last.
 */
export function bySourceOrder(a: string, b: string): number {
  const left = spanOfKey(a);
  const right = spanOfKey(b);
  if (left === null || right === null) {
    return Number(left === null) - Number(right === null) || a.localeCompare(b);
  }
  return (
    left.start - right.start ||
    right.end - left.end ||
    textOrder(left.file, right.file)
  );
}

/**
 * Orders node keys from many files, one file after another. The rows of
 * an answer come in the order the rules derived them, which depends on
 * what was asked before, so a list a summary shows is put in this order.
 */
export function byFileAndPlace(a: string, b: string): number {
  return (
    textOrder(spanFileOf(a) ?? "", spanFileOf(b) ?? "") || bySourceOrder(a, b)
  );
}

function textOrder(a: string, b: string): number {
  return a === b ? 0 : a < b ? -1 : 1;
}

/**
 * The node a key refers to: the smallest node over the span, walked up
 * to the one whose span matches. A key that is not a node, such as a
 * name, has none. A node of a type in `neverKeyed`, such as the content
 * of Ruby's `%w[users]` word, is passed over for its parent of one span.
 */
export function nodeOfKey<N extends SpannedNode<N>>(
  rootsByFile: ReadonlyMap<string, N>,
  key: string,
  neverKeyed: ReadonlySet<string> = KEYS_EVERY_TYPE,
): N | null {
  const span = spanOfKey(key);
  if (span === null) {
    return null;
  }
  const root = rootsByFile.get(span.file);
  const { start, end } = span;
  if (root === undefined || end <= start) {
    return null;
  }
  let current: N | null = root.descendantForIndex(start, end - 1);
  while (current !== null) {
    if (
      current.startIndex === start &&
      current.endIndex === end &&
      !neverKeyed.has(current.type)
    ) {
      return current;
    }
    if (current.startIndex < start || current.endIndex > end) {
      return null;
    }
    current = current.parent;
  }
  return null;
}
