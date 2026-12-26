/**
 * Which sides of a boundary a pack or an adapter can read.
 *
 * When a run leaves code unread, that code could be the side of a
 * boundary a claim says is missing: the handler of a route, or the query
 * that reads a column. A pack states the sides it reads, so a read
 * that failed covers the claims its packs could have settled and leaves
 * the rest alone. A test in the CLI runs every pack over its fixtures
 * and compares what comes out with what the pack states.
 */

import type { PackDeclaration, PackLanguage } from "./packDeclaration.js";
import type { Semantics } from "./semantics/registry.js";

export interface PackSide {
  /**
   * A binding's `semantics.name`. A call inside the process and a write
   * to the process's own streams have no other side that could be
   * missing, so neither is stated.
   */
  semantics: Exclude<Semantics["name"], "function-call" | "io">;
  /** On a message bus, the provider sends and the consumer receives. */
  role: "provider" | "consumer";
  /**
   * The one store or bus the pack reads, as `storageSystem` or
   * `messageBus` spells it. Absent means any.
   */
  system?: string;
}

const SIDES_OF_KIND: Readonly<
  Record<PackDeclaration["kind"], readonly PackSide[]>
> = {
  framework: [
    { semantics: "rest", role: "provider" },
    { semantics: "graphql-resolver", role: "provider" },
    { semantics: "rpc", role: "provider" },
    { semantics: "message-bus", role: "consumer" },
    { semantics: "unit-invocation", role: "provider" },
  ],
  client: [
    { semantics: "rest", role: "consumer" },
    { semantics: "graphql-operation", role: "consumer" },
    { semantics: "rpc", role: "consumer" },
  ],
  effects: [
    { semantics: "storage", role: "consumer" },
    { semantics: "runtime-config", role: "consumer" },
    { semantics: "message-bus", role: "provider" },
    { semantics: "unit-invocation", role: "consumer" },
  ],
};

/** The sides a pack reads: the ones it states, or the ones of its kind. */
export function packSides(declares: PackDeclaration): readonly PackSide[] {
  return declares.sides ?? SIDES_OF_KIND[declares.kind];
}

/** Every side a pack can read, for a pack suss does not ship. */
export const EVERY_PACK_SIDE: readonly PackSide[] =
  Object.values(SIDES_OF_KIND).flat();

/**
 * The sides an adapter reads itself, whichever packs run. The Python,
 * Ruby and Go adapters read the environment, and in TypeScript a pack
 * does.
 */
export const ADAPTER_SIDES: Readonly<
  Record<PackLanguage, readonly PackSide[]>
> = {
  typescript: [],
  python: [{ semantics: "runtime-config", role: "consumer" }],
  ruby: [{ semantics: "runtime-config", role: "consumer" }],
  rust: [],
  go: [{ semantics: "runtime-config", role: "consumer" }],
};
