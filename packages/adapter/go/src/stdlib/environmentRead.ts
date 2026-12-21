/**
 * What the environment chain says one call reads, asked over the facts.
 * The defaulted rule asks it about a read and about the tests around it,
 * so `if os.Getenv("X") != "" { use(os.Getenv("X")) }` is one variable
 * to both, and the rule and the chain agree on what counts as a read.
 */

import { siteReadOf } from "@suss/recognize";
import { factCallOps, factReadOps } from "@suss/recognize/ops";

import { nodeKey } from "../facts/names.js";
import { ENVIRONMENT } from "./environment.js";

import type { SiteRead } from "@suss/recognize";
import type { GoFactSource } from "../factSource.js";
import type { GoNode } from "../parser.js";

/** What the environment chain says the call in `file` reads, or null for any node it doesn't read. */
export function environmentReadAt(
  node: GoNode,
  file: string,
  source: GoFactSource,
): SiteRead | null {
  if (node.type !== "call_expression") {
    return null;
  }
  const key = nodeKey(file, node);
  return siteReadOf(ENVIRONMENT.declared, {
    read: factReadOps(key, source),
    ops: factCallOps(key, source),
  });
}

/** Two reads of one written-out variable, or of one computed key written the same way. */
export function readsSameVariable(one: SiteRead, other: SiteRead): boolean {
  return one.entry === null
    ? other.entry === null && one.keySource === other.keySource
    : one.entry === other.entry;
}
