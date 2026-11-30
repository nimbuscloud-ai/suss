/**
 * A remote procedure call as a boundary: a gRPC method, and the same
 * method reached over Connect, gRPC-Web or Twirp. A server, a client and
 * the `.proto` that declares the method all bind to `package.Service/Method`,
 * kept as three fields because code usually says the service and the
 * method and only sometimes the package.
 *
 * Each library respells the method, `convert` in grpc-js and `say_hello`
 * in Ruby, so the key folds case and underscores and the label keeps the
 * source's spelling. The wire goes in the binding's transport and stays
 * out of the key. The checker's rpc pass pairs these boundaries, since a
 * client that never says its package still has to meet its method.
 */

import { z } from "zod";

import { foldedRpcName, rpcIdentityKey } from "../identityKeys.js";
import { defineBoundarySemantics } from "./definition.js";

export const RpcSemanticsSchema = z.object({
  name: z.literal("rpc"),
  /** The proto package, `hipstershop`. Null when the code never says it. */
  package: z.string().min(1).nullable(),
  /** The service, `CurrencyService`. Null when the code never says which. */
  service: z.string().min(1).nullable(),
  /** The method as the `.proto` spells it when known, `Convert`, else as the code spells it. */
  method: z.string().min(1).nullable(),
});

export type RpcSemantics = z.infer<typeof RpcSemanticsSchema>;

/**
 * The wires an rpc library speaks, one of which a binding's transport
 * says. A Connect server takes calls over all of the first three.
 */
export const RPC_TRANSPORTS = ["grpc", "connect", "grpc-web", "twirp"] as const;

export type RpcTransport = (typeof RPC_TRANSPORTS)[number];

/** The parts of a method's name, as a binding or a person states them. */
type RpcName = Omit<RpcSemantics, "name">;

const PREFIX = "rpc:";

/**
 * The method a person wrote out, or null when the text is not one. The
 * package is everything before the last dot ahead of the slash, so
 * `rpc:google.pubsub.v1.Publisher/Publish` has the package
 * `google.pubsub.v1`.
 */
function rpcSpelling(
  raw: string,
): { package: string | null; service: string; method: string } | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith(PREFIX)) {
    return null;
  }
  const found = /^(?:([^\s/]+)\.)?([^\s./]+)\/([^\s./]+)$/.exec(
    trimmed.slice(PREFIX.length),
  );
  if (found === null) {
    return null;
  }
  return {
    package: found[1] ?? null,
    service: found[2] as string,
    method: found[3] as string,
  };
}

/** A null package agrees with any package, since the other side may say the one this side leaves out. */
function packagesAgree(a: string | null, b: string | null): boolean {
  return a === null || b === null || foldedRpcName(a) === foldedRpcName(b);
}

/**
 * Whether two spellings can refer to one method: the service and the
 * method fold to the same words, and the packages agree. One missing
 * its service or its method refers to no method at all. The rpc pass
 * pairs a client with the methods this accepts, and `suss ask` picks out
 * the boundaries it accepts, so the two list the same callers.
 */
export function rpcNamesMeet(a: RpcName, b: RpcName): boolean {
  if (
    a.service === null ||
    a.method === null ||
    b.service === null ||
    b.method === null
  ) {
    return false;
  }
  return (
    foldedRpcName(a.service) === foldedRpcName(b.service) &&
    foldedRpcName(a.method) === foldedRpcName(b.method) &&
    packagesAgree(a.package, b.package)
  );
}

/** A part the source did not state, as a label prints it. */
function labelPart(part: string | null, what: string): string {
  return part ?? `(${what} not stated)`;
}

export const rpcSemantics = defineBoundarySemantics({
  name: "rpc",
  schema: RpcSemanticsSchema,
  // `rpc.method` is the three fields joined, and a mapping takes one
  // field to one attribute. A reader joining against a trace joins the
  // parts itself.
  semconv: {},
  behavior: {
    /** A failure reaches the caller as an error with a status of its own, and never as a reply with an HTTP status. */
    exchangesHttpResponses: false,
    leavesTheProcess: true,
    /** The rpc pass lists every client and method it could not pair, with the reason. */
    reportsUnpairedItself: true,
    /**
     * `"rpc:package.service/method"`, folded, or `"rpc:service/method"`
     * when the code never says the package. Null when the service or the
     * method is not stated.
     */
    identityKey(semantics) {
      if (semantics.service === null || semantics.method === null) {
        return null;
      }
      return rpcIdentityKey({
        package: semantics.package,
        service: semantics.service,
        method: semantics.method,
      });
    },
    /**
     * No bucket, so the generic keyed pass leaves rpc to its own pass. A
     * bucket by the full key would keep a client that never says its
     * package away from the method it calls.
     */
    pairingKey: () => null,
    /** The rpc pass pairs any method whose service and method are stated. */
    canPair: (semantics) =>
      semantics.service !== null && semantics.method !== null,
    /** The method as the source spells it, `rpc:hipstershop.CurrencyService/Convert`. */
    displayLabel(semantics) {
      const service = labelPart(semantics.service, "service");
      const qualified =
        semantics.package === null
          ? service
          : `${semantics.package}.${service}`;
      return `${PREFIX}${qualified}/${labelPart(semantics.method, "method")}`;
    },
    /**
     * A rule written the way the label prints matches whichever way the
     * code spells the method, because the rule is folded the way the key
     * is.
     */
    ruleBoundary: {
      claims(raw) {
        return raw.trim().startsWith(PREFIX);
      },
      normalize(raw) {
        const spelled = rpcSpelling(raw);
        return spelled === null ? raw.trim() : rpcIdentityKey(spelled);
      },
    },
    /**
     * A method written out picks out the boundaries `rpcNamesMeet`
     * accepts. `rpc:hipstershop.CurrencyService/Convert` picks out a
     * client that never says its package, and `rpc:CurrencyService/Convert`
     * picks out the method in every package that declares it.
     */
    spelledInFull: {
      claims(raw) {
        return rpcSpelling(raw) !== null;
      },
      picksOut(raw, semantics) {
        const spelled = rpcSpelling(raw);
        return spelled !== null && rpcNamesMeet(spelled, semantics);
      },
    },
  },
});
