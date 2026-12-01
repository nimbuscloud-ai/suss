/**
 * How an rpc method keys, how a person writes one, and how a rule meets
 * it. The libraries respell the method and often leave out the package,
 * so every check here is about two spellings of one method meeting and
 * two different methods staying apart.
 */

import { describe, expect, it } from "vitest";

import {
  boundaryKey,
  canPair,
  displayLabel,
  exchangesHttpResponses,
  leavesTheProcess,
  pairingKey,
  reportsUnpairedItself,
} from "../boundaryKey.js";
import { namesBoundary, namesBoundaryExactly } from "../boundarySpelling.js";
import { BoundaryBindingSchema, rpcBinding } from "../index.js";
import { semconvAttributes } from "../semconv.js";
import {
  normalizeRuleBoundary,
  ruleBoundaryMatchesKey,
} from "../suppressions.js";
import { rpcNamesMeet } from "./rpc.js";

import type { BoundaryBinding } from "../index.js";

const method = (
  pkg: string | null,
  service: string | null,
  name: string | null,
): BoundaryBinding =>
  rpcBinding({
    transport: "grpc",
    recognition: "test",
    package: pkg,
    service,
    method: name,
  });

const declared = method("acme.billing", "LedgerService", "PostEntry");

describe("an rpc boundary's key", () => {
  it("is the package, the service and the method, folded", () => {
    expect(boundaryKey(declared)).toBe(
      "rpc:acme.billing.ledgerservice/postentry",
    );
    expect(boundaryKey(method(null, "LedgerService", "PostEntry"))).toBe(
      "rpc:ledgerservice/postentry",
    );
  });

  it("is one key for every library's spelling of the method", () => {
    const spellings = ["PostEntry", "postEntry", "post_entry"].map((name) =>
      boundaryKey(method("acme.billing", "LedgerService", name)),
    );
    expect(new Set(spellings)).toEqual(
      new Set(["rpc:acme.billing.ledgerservice/postentry"]),
    );
  });

  it("is null when the code does not say the service or the method", () => {
    expect(boundaryKey(method("acme.billing", null, "PostEntry"))).toBeNull();
    expect(
      boundaryKey(method("acme.billing", "LedgerService", null)),
    ).toBeNull();
  });
});

describe("how an rpc boundary pairs", () => {
  it("has no bucket in the generic pass, so the rpc pass pairs it", () => {
    expect(pairingKey(declared)).toBeNull();
    expect(canPair(declared)).toBe(true);
  });

  it("cannot pair a stub whose service the code never says", () => {
    expect(canPair(method(null, null, "PostEntry"))).toBe(false);
  });

  it("is not an HTTP exchange and reports its own unpaired sides", () => {
    expect(exchangesHttpResponses(declared)).toBe(false);
    expect(leavesTheProcess(declared)).toBe(true);
    expect(reportsUnpairedItself(declared)).toBe(true);
  });

  it("meets a spelling with no package, and not one with another package", () => {
    const named = (pkg: string | null, service: string, name: string) => ({
      package: pkg,
      service,
      method: name,
    });
    const proto = named("acme.billing", "LedgerService", "PostEntry");
    expect(
      rpcNamesMeet(proto, named(null, "LedgerService", "post_entry")),
    ).toBe(true);
    expect(
      rpcNamesMeet(proto, named("acme.audit", "LedgerService", "PostEntry")),
    ).toBe(false);
    expect(
      rpcNamesMeet(
        proto,
        named("acme.billing", "LedgerService", "PostEntries"),
      ),
    ).toBe(false);
    expect(
      rpcNamesMeet(proto, {
        package: null,
        service: null,
        method: "PostEntry",
      }),
    ).toBe(false);
  });
});

describe("an rpc boundary's label", () => {
  it("keeps the spelling the source wrote", () => {
    expect(displayLabel(declared)).toBe(
      "rpc:acme.billing.LedgerService/PostEntry",
    );
    expect(displayLabel(method(null, "LedgerService", "postEntry"))).toBe(
      "rpc:LedgerService/postEntry",
    );
  });

  it("says which part the source left out", () => {
    expect(displayLabel(method(null, null, "postEntry"))).toBe(
      "rpc:(service not stated)/postEntry",
    );
  });

  it("has no attribute of its own in the semantic conventions", () => {
    expect(semconvAttributes(declared)).toEqual({});
  });
});

describe("a method a person writes out", () => {
  const client = method(null, "LedgerService", "postEntry");
  const audit = method("acme.audit", "LedgerService", "PostEntry");

  it("picks out a client that never says its package", () => {
    expect(
      namesBoundary("rpc:acme.billing.LedgerService/PostEntry", client),
    ).toBe(true);
    expect(
      namesBoundaryExactly("rpc:acme.billing.LedgerService/PostEntry", client),
    ).toBe(true);
  });

  it("leaves out the same method in another package", () => {
    expect(
      namesBoundary("rpc:acme.billing.LedgerService/PostEntry", audit),
    ).toBe(false);
    expect(namesBoundary("rpc:LedgerService/PostEntry", audit)).toBe(true);
  });

  it("leaves out a method that only shares its words", () => {
    expect(
      namesBoundary(
        "rpc:acme.billing.LedgerService/PostEntry",
        method("acme.billing", "LedgerService", "PostEntryBatch"),
      ),
    ).toBe(false);
  });

  it("is matched by its words when it is not written out in full", () => {
    expect(namesBoundary("LedgerService", declared)).toBe(true);
    expect(namesBoundary("rpc:LedgerService", declared)).toBe(true);
  });
});

describe("a suppression rule at an rpc boundary", () => {
  it("is folded the way the key is", () => {
    expect(
      normalizeRuleBoundary(" rpc:acme.billing.LedgerService/PostEntry "),
    ).toBe("rpc:acme.billing.ledgerservice/postentry");
  });

  it("matches the key whichever way the code spelled the method", () => {
    const client = method("acme.billing", "LedgerService", "post_entry");
    expect(
      ruleBoundaryMatchesKey(
        "rpc:acme.billing.LedgerService/PostEntry",
        boundaryKey(client),
      ),
    ).toBe(true);
  });

  it("leaves a string that is not a method as it was written", () => {
    expect(normalizeRuleBoundary("rpc:LedgerService")).toBe(
      "rpc:LedgerService",
    );
    expect(normalizeRuleBoundary("GET /ledger/:id")).toBe("GET /ledger/{id}");
  });
});

describe("rpcBinding", () => {
  it("builds a binding the schema accepts", () => {
    expect(BoundaryBindingSchema.safeParse(declared).success).toBe(true);
    expect(declared).toEqual({
      transport: "grpc",
      semantics: {
        name: "rpc",
        package: "acme.billing",
        service: "LedgerService",
        method: "PostEntry",
      },
      recognition: "test",
    });
  });

  it("refuses an empty part, which has to be null", () => {
    expect(() => method("", "LedgerService", "PostEntry")).toThrow(
      /rpc package/,
    );
    expect(() => method(null, "", "PostEntry")).toThrow(/rpc service/);
    expect(() => method(null, "LedgerService", "")).toThrow(/rpc method/);
    expect(
      BoundaryBindingSchema.safeParse({
        ...declared,
        semantics: { ...declared.semantics, method: "" },
      }).success,
    ).toBe(false);
  });
});
