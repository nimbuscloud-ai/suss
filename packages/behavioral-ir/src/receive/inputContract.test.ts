import { describe, expect, it } from "vitest";

import {
  functionCallBinding,
  messageBusBinding,
  restBinding,
  storageBinding,
} from "@suss/ir-core";

import {
  boundaryInputPathOf,
  boundaryInputReads,
  boundarySourcePathOf,
  type CarriesPayload,
  carriesPayloadFor,
  checkReceivedInput,
  compareSupplied,
  formatPath,
  messageBodyReadSet,
  readPathOf,
  readSetOf,
  readsBesideTheRequest,
} from "./inputContract.js";

import type { BehavioralSummary, Input } from "../index.js";

const arrivesAsEvent: CarriesPayload = (input) =>
  input.type === "parameter" && input.role === "event";

function parameter(name: string, role: string | null, position = 0): Input {
  return { type: "parameter", name, position, role, shape: null };
}

function receiver(opts: {
  inputs: Input[];
  reads?: Array<{ input: string; path: string[] }>;
}): BehavioralSummary {
  return {
    kind: "handler",
    location: {
      file: "src/worker.ts",
      range: { start: 0, end: 0 },
      exportName: null,
    },
    identity: { name: "worker", exportPath: null, boundaryBinding: null },
    inputs: opts.inputs,
    transitions: [],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
    ...(opts.reads !== undefined ? { inputReads: opts.reads } : {}),
  };
}

/** An object literal the way an adapter records a call argument. */
function sent(fields: Record<string, unknown>): unknown {
  return { kind: "object", fields };
}

const NAME = { kind: "identifier", name: "x" };

describe("readSetOf", () => {
  it("gives the path from the payload's root for a read off the event", () => {
    const result = readSetOf(
      receiver({
        inputs: [parameter("message", "event")],
        reads: [{ input: "message", path: ["data", "invoiceId"] }],
      }),
      arrivesAsEvent,
    );
    expect(result).toEqual({
      read: true,
      reads: { paths: [["data", "invoiceId"]], rootedAtPayload: false },
    });
  });

  it("puts a destructured parameter's role first, not the renamed binding", () => {
    const result = readSetOf(
      receiver({
        inputs: [parameter("labelText", "label")],
        reads: [{ input: "labelText", path: [] }],
      }),
      arrivesAsEvent,
    );
    expect(result).toEqual({
      read: true,
      reads: { paths: [["label"]], rootedAtPayload: true },
    });
  });

  it("knows a hook return by its hook, and leaves a parameter's role alone", () => {
    const carriesHook: CarriesPayload = (input) => input.type === "hookReturn";
    const result = readSetOf(
      receiver({
        inputs: [
          { type: "hookReturn", hook: "useQuery", destructuredFields: [] },
          parameter("props", "props"),
        ],
        reads: [
          { input: "useQuery", path: ["data", "id"] },
          { input: "props", path: ["label"] },
        ],
      }),
      carriesHook,
    );
    expect(result).toEqual({
      read: true,
      reads: {
        paths: [
          ["data", "id"],
          ["props", "label"],
        ],
        rootedAtPayload: false,
      },
    });
  });

  it("knows a context value by its context", () => {
    const carriesContext: CarriesPayload = (input) =>
      input.type === "contextValue";
    const result = readSetOf(
      receiver({
        inputs: [
          { type: "contextValue", context: "Tenant", accessedFields: [] },
        ],
        reads: [{ input: "Tenant", path: ["id"] }],
      }),
      carriesContext,
    );
    expect(result).toEqual({
      read: true,
      reads: { paths: [["id"]], rootedAtPayload: false },
    });
  });

  it("declines when the summary recorded no reads", () => {
    const result = readSetOf(
      receiver({ inputs: [parameter("message", "event")] }),
      arrivesAsEvent,
    );
    expect(result).toEqual({ read: false, reason: "no-reads" });
  });

  it("declines when a rest parameter could be consuming anything", () => {
    const result = readSetOf(
      receiver({
        inputs: [parameter("message", "event"), parameter("rest", "rest", 1)],
        reads: [{ input: "message", path: ["data"] }],
      }),
      arrivesAsEvent,
    );
    expect(result).toEqual({ read: false, reason: "rest-parameter" });
  });

  it("declines when the payload is used whole and could be forwarded", () => {
    const result = readSetOf(
      receiver({
        inputs: [parameter("message", "event")],
        reads: [
          { input: "message", path: ["data", "invoiceId"] },
          { input: "message", path: [] },
        ],
      }),
      arrivesAsEvent,
    );
    expect(result).toEqual({ read: false, reason: "payload-used-whole" });
  });

  it("declines when every read came through an input it cannot place", () => {
    const result = readSetOf(
      receiver({
        inputs: [parameter("message", "event")],
        reads: [{ input: "somethingElse", path: ["id"] }],
      }),
      arrivesAsEvent,
    );
    expect(result).toEqual({ read: false, reason: "no-reads" });
  });
});

describe("compareSupplied", () => {
  const readsInvoiceId = {
    paths: [["data", "invoiceId"]],
    rootedAtPayload: false,
  };

  it("reports a nested path the sender does not set", () => {
    const result = compareSupplied(readsInvoiceId, [
      sent({ subject: NAME, data: sent({ id: NAME }) }),
    ]);
    expect(result).toEqual({
      compared: true,
      unsupplied: [["data", "invoiceId"]],
    });
  });

  it("declines when a sender passed something with no fields to read", () => {
    const result = compareSupplied(readsInvoiceId, ["a bare string"]);
    expect(result).toEqual({ compared: false, reason: "sender-opaque" });
  });

  it("reports nothing when the sender sets the path", () => {
    const result = compareSupplied(readsInvoiceId, [
      sent({ subject: NAME, data: sent({ invoiceId: NAME }) }),
    ]);
    expect(result).toEqual({ compared: true, unsupplied: [] });
  });

  it("takes one sender out of several as enough", () => {
    const result = compareSupplied(readsInvoiceId, [
      sent({ data: sent({ id: NAME }) }),
      sent({ data: sent({ invoiceId: NAME }) }),
    ]);
    expect(result).toEqual({ compared: true, unsupplied: [] });
  });

  it("treats a value it cannot see into as supplying what is asked of it", () => {
    const result = compareSupplied(readsInvoiceId, [
      sent({ data: { kind: "call", callee: "buildData", args: [] } }),
    ]);
    expect(result).toEqual({ compared: true, unsupplied: [] });
  });

  it("declines when one sender's whole value cannot be read into", () => {
    const result = compareSupplied(readsInvoiceId, [
      sent({ data: sent({ id: NAME }) }),
      { kind: "identifier", name: "payload" },
    ]);
    expect(result).toEqual({ compared: false, reason: "sender-opaque" });
  });

  it("declines when there is no sender to compare against", () => {
    expect(compareSupplied(readsInvoiceId, [])).toEqual({
      compared: false,
      reason: "sender-opaque",
    });
  });

  it("declines when the receiver is walking the platform's envelope", () => {
    const result = compareSupplied(
      { paths: [["Records"]], rootedAtPayload: false },
      [sent({ id: NAME, total: NAME })],
    );
    expect(result).toEqual({ compared: false, reason: "different-object" });
  });

  it("still reports a wholesale rename read off the parsed message", () => {
    const result = compareSupplied(
      { paths: [["totalAmount"]], rootedAtPayload: true },
      [sent({ id: NAME, total: NAME })],
    );
    expect(result).toEqual({ compared: true, unsupplied: [["totalAmount"]] });
  });

  it("compares the rest when one outermost name is shared", () => {
    const result = compareSupplied(
      { paths: [["data", "invoiceId"], ["subject"]], rootedAtPayload: false },
      [sent({ subject: NAME, data: sent({ id: NAME }) })],
    );
    expect(result).toEqual({
      compared: true,
      unsupplied: [["data", "invoiceId"]],
    });
  });
});

describe("checkReceivedInput", () => {
  it("passes the read-set reason straight through", () => {
    const result = checkReceivedInput({
      receiver: receiver({ inputs: [parameter("message", "event")] }),
      carriesPayload: arrivesAsEvent,
      supplied: [sent({ id: NAME })],
    });
    expect(result).toEqual({ compared: false, reason: "no-reads" });
  });

  it("reports the paths the sender leaves out", () => {
    const result = checkReceivedInput({
      receiver: receiver({
        inputs: [parameter("message", "event")],
        reads: [{ input: "message", path: ["data", "invoiceId"] }],
      }),
      carriesPayload: arrivesAsEvent,
      supplied: [sent({ data: sent({ id: NAME }) })],
    });
    expect(result).toEqual({
      compared: true,
      unsupplied: [["data", "invoiceId"]],
    });
  });
  it("satisfies an anyOf group when any key is supplied and returns unsuppliedAnyOf otherwise", () => {
    const supplied = [
      {
        kind: "object",
        fields: {
          orderId: { kind: "string", value: "1" },
          title: { kind: "string", value: "hi" },
        },
      },
    ];
    expect(
      compareSupplied(
        {
          paths: [["orderId"]],
          anyOf: [["note", "title"]],
          rootedAtPayload: true,
        },
        supplied,
      ),
    ).toEqual({ compared: true, unsupplied: [] });

    expect(
      compareSupplied(
        {
          paths: [["orderId"]],
          anyOf: [["note", "summary"]],
          rootedAtPayload: true,
        },
        supplied,
      ),
    ).toEqual({
      compared: true,
      unsupplied: [],
      unsuppliedAnyOf: [["note", "summary"]],
    });
  });
});

describe("formatPath", () => {
  it("writes a path the way the source spells it", () => {
    expect(formatPath(["data", "invoiceId"])).toBe("data.invoiceId");
  });
});

describe("messageBodyReadSet", () => {
  it("declines when the handler read a field of the platform's own record", () => {
    const result = messageBodyReadSet(
      receiver({
        inputs: [parameter("event", "event")],
        reads: [{ input: "event", path: ["Records", "body"] }],
      }),
      "aws_sqs",
    );
    expect(result).toEqual({ read: false, reason: "platform-envelope" });
  });

  it("treats a handler that read no envelope field as holding the parsed message", () => {
    const result = messageBodyReadSet(
      receiver({
        inputs: [parameter("event", "event")],
        reads: [{ input: "event", path: ["orderId"] }],
      }),
      "aws_sqs",
    );
    expect(result).toEqual({
      read: true,
      reads: { paths: [["orderId"]], rootedAtPayload: true },
    });
  });

  it("passes a read set too short to compare straight through", () => {
    const result = messageBodyReadSet(
      receiver({ inputs: [parameter("event", "event")] }),
      "aws_sqs",
    );
    expect(result).toEqual({ read: false, reason: "no-reads" });
  });

  it("leaves the read set alone for a bus with no envelope of its own", () => {
    const result = messageBodyReadSet(
      receiver({
        inputs: [parameter("event", "event")],
        reads: [{ input: "event", path: ["orderId"] }],
      }),
      "kafka",
    );
    expect(result).toEqual({
      read: true,
      reads: { paths: [["orderId"]], rootedAtPayload: false },
    });
  });
});

describe("boundaryInputReads", () => {
  it("gives every parameter of a function-call boundary under its own role", () => {
    const result = boundaryInputReads(
      receiver({
        inputs: [parameter("provider", "provider"), parameter("c", "consumer")],
        reads: [
          { input: "provider", path: [] },
          { input: "c", path: ["identity"] },
        ],
      }),
      functionCallBinding({
        transport: "in-process",
        recognition: "code",
        package: "@suss/checker",
      }),
    );
    expect(result).toEqual({
      read: true,
      reads: {
        paths: [["provider"], ["consumer", "identity"]],
        rootedAtPayload: true,
      },
    });
  });

  it("goes through the envelope for a message-bus boundary", () => {
    const result = boundaryInputReads(
      receiver({
        inputs: [parameter("event", "event")],
        reads: [{ input: "event", path: ["Records", "body"] }],
      }),
      messageBusBinding({
        recognition: "code",
        messageBus: "aws_sqs",
        channel: "orders",
      }),
    );
    expect(result).toEqual({ read: false, reason: "platform-envelope" });
  });

  it("declines for a REST route whose pack never said how it spells a request", () => {
    const result = boundaryInputReads(
      receiver({
        inputs: [parameter("req", "request")],
        reads: [{ input: "req", path: ["headers", "x-tenant-id"] }],
      }),
      restBinding({
        transport: "http",
        method: "GET",
        path: "/invoices",
        recognition: "code",
      }),
    );
    expect(result).toEqual({ read: false, reason: "unmapped-protocol" });
  });
});

const GET_INVOICES = restBinding({
  transport: "http",
  method: "GET",
  path: "/invoices/:id",
  recognition: "express",
});

/** Where an Express handler reads each part of the request. */
const EXPRESS_SPELLING = {
  headers: { path: ["request", "headers"], saysWhichField: true },
  query: { path: ["request", "query"], saysWhichField: true },
  params: { path: ["request", "params"], saysWhichField: true },
  body: { path: ["request", "body"], saysWhichField: true },
};

function route(
  reads: Array<{ input: string; path: string[] }>,
  spelling: unknown = EXPRESS_SPELLING,
): BehavioralSummary {
  return {
    ...receiver({
      inputs: [
        parameter("req", "request"),
        parameter("res", "response", 1),
        parameter("next", "next", 2),
      ],
      reads,
    }),
    metadata: { requestSpelling: spelling },
  };
}

describe("boundaryInputReads on a REST route", () => {
  it("writes a read as the section the author declares it under", () => {
    const result = boundaryInputReads(
      route([
        { input: "req", path: ["headers", "x-tenant-id"] },
        { input: "req", path: ["query", "dryRun"] },
        { input: "req", path: ["params", "id"] },
      ]),
      GET_INVOICES,
    );
    expect(result).toEqual({
      read: true,
      reads: {
        paths: [
          ["headers", "x-tenant-id"],
          ["query", "dryRun"],
          ["params", "id"],
        ],
        rootedAtPayload: true,
      },
    });
  });

  it("drops a read that falls under no part of the request", () => {
    const result = boundaryInputReads(
      route([
        { input: "req", path: ["user", "id"] },
        { input: "res", path: ["json"] },
        { input: "req", path: ["params", "id"] },
      ]),
      GET_INVOICES,
    );
    expect(result).toEqual({
      read: true,
      reads: { paths: [["params", "id"]], rootedAtPayload: true },
    });
  });

  it("declines when nothing the route read is part of the request", () => {
    const result = boundaryInputReads(
      route([{ input: "res", path: ["json"] }]),
      GET_INVOICES,
    );
    expect(result).toEqual({ read: false, reason: "no-reads" });
  });

  it("reads a section whole when the route handed it to a validator", () => {
    const result = boundaryInputReads(
      route([{ input: "req", path: ["body"] }]),
      GET_INVOICES,
    );
    expect(result).toEqual({
      read: true,
      reads: { paths: [["body"]], rootedAtPayload: true },
    });
  });

  it("takes the named read of a destructured section over the bare one", () => {
    const result = boundaryInputReads(
      route([
        { input: "req", path: ["params"] },
        { input: "req", path: ["params", "id"] },
      ]),
      GET_INVOICES,
    );
    expect(result).toEqual({
      read: true,
      reads: { paths: [["params", "id"]], rootedAtPayload: true },
    });
  });

  it("stands down when a rest parameter could be taking anything else", () => {
    const withRest: BehavioralSummary = {
      ...receiver({
        inputs: [parameter("args", "rest")],
        reads: [{ input: "args", path: ["0", "headers"] }],
      }),
      metadata: { requestSpelling: EXPRESS_SPELLING },
    };
    expect(boundaryInputReads(withRest, GET_INVOICES)).toEqual({
      read: false,
      reason: "rest-parameter",
    });
  });

  it("counts what the middleware around the route reads as the route's", () => {
    const middleware = receiver({
      inputs: [parameter("req", "request"), parameter("res", "response", 1)],
      reads: [{ input: "req", path: ["headers", "x-tenant-id"] }],
    });
    const result = boundaryInputReads(
      route([{ input: "req", path: ["params", "id"] }]),
      GET_INVOICES,
      [middleware],
    );
    expect(result).toEqual({
      read: true,
      reads: {
        paths: [
          ["params", "id"],
          ["headers", "x-tenant-id"],
        ],
        rootedAtPayload: true,
      },
    });
  });

  it("compares a section whole when no read of it says which field", () => {
    const hono = {
      headers: { path: ["context", "req", "header"], saysWhichField: false },
    };
    const result = boundaryInputReads(
      {
        ...receiver({
          inputs: [parameter("c", "context")],
          reads: [{ input: "c", path: ["req", "header"] }],
        }),
        metadata: { requestSpelling: hono },
      },
      GET_INVOICES,
    );
    expect(result).toEqual({
      read: true,
      reads: { paths: [["headers"]], rootedAtPayload: true },
    });
  });
});

describe("boundaryInputPathOf", () => {
  it("spells a guard on a header the way a read of it is spelled", () => {
    const path = boundaryInputPathOf(
      route([{ input: "req", path: ["headers", "x-tenant-id"] }]),
      GET_INVOICES,
      { type: "input", inputRef: "req", path: ["headers", "x-tenant-id"] },
    );
    expect(path).toEqual(["headers", "x-tenant-id"]);
  });

  it("gives nothing for a guard on something the request does not carry", () => {
    const path = boundaryInputPathOf(route([]), GET_INVOICES, {
      type: "input",
      inputRef: "req",
      path: ["user", "id"],
    });
    expect(path).toBeNull();
  });

  it("puts the parameter's role first on a function-call boundary", () => {
    const path = boundaryInputPathOf(
      receiver({ inputs: [parameter("c", "consumer")] }),
      functionCallBinding({
        transport: "in-process",
        recognition: "code",
        package: "@suss/checker",
      }),
      { type: "input", inputRef: "c", path: ["identity"] },
    );
    expect(path).toEqual(["consumer", "identity"]);
  });

  it("starts at the message body on a message-bus boundary", () => {
    const path = boundaryInputPathOf(
      receiver({ inputs: [parameter("event", "event")] }),
      messageBusBinding({
        recognition: "code",
        messageBus: "aws_sqs",
        channel: "orders",
      }),
      { type: "input", inputRef: "event", path: ["orderId"] },
    );
    expect(path).toEqual(["orderId"]);
  });

  it("gives nothing on a protocol that has not said how it spells a read", () => {
    const path = boundaryInputPathOf(
      receiver({ inputs: [parameter("row", "row")] }),
      storageBinding({
        recognition: "code",
        storageSystem: "aws.dynamodb",
        scope: "default",
        container: "Invoices",
      }),
      { type: "input", inputRef: "row", path: ["id"] },
    );
    expect(path).toBeNull();
  });
});

describe("readsBesideTheRequest", () => {
  const propertyChain = (input: string, ...path: string[]) =>
    path.reduce<Parameters<typeof readsBesideTheRequest>[1]>(
      (from, property) => ({
        type: "derived",
        from,
        derivation: { type: "propertyAccess", property },
      }),
      { type: "input", inputRef: input, path: [] },
    );

  it("says a field middleware put on the request is beside it", () => {
    expect(
      readsBesideTheRequest(
        route([]),
        propertyChain("req", "sanitizedQuery", "export"),
      ),
    ).toBe(true);
  });

  it("says state on the response object is beside the request", () => {
    expect(
      readsBesideTheRequest(
        route([]),
        propertyChain("res", "locals", "payload"),
      ),
    ).toBe(true);
  });

  it("reads a field of a request section as part of the request", () => {
    expect(
      readsBesideTheRequest(route([]), propertyChain("req", "query", "export")),
    ).toBe(false);
  });

  it("follows an index read and a destructure the same as a property read", () => {
    const indexed = {
      type: "derived" as const,
      from: propertyChain("res", "locals"),
      derivation: { type: "indexAccess" as const, index: "payload" },
    };
    const destructured = {
      type: "derived" as const,
      from: { type: "input" as const, inputRef: "req", path: [] },
      derivation: { type: "destructured" as const, field: "sanitizedQuery" },
    };
    expect([
      readsBesideTheRequest(route([]), indexed),
      readsBesideTheRequest(route([]), destructured),
    ]).toEqual([true, true]);
  });

  it("says nothing for a value that does not start at a parameter", () => {
    const fromDependency = {
      type: "derived" as const,
      from: { type: "dependency" as const, name: "getUser", accessChain: [] },
      derivation: { type: "propertyAccess" as const, property: "locals" },
    };
    const throughACall = {
      type: "derived" as const,
      from: propertyChain("res", "locals"),
      derivation: { type: "methodCall" as const, method: "get", args: [] },
    };
    expect([
      readsBesideTheRequest(route([]), fromDependency),
      readsBesideTheRequest(route([]), throughACall),
    ]).toEqual([false, true]);
  });

  it("says nothing for a handler whose pack declared no sections", () => {
    expect(
      readsBesideTheRequest(
        receiver({ inputs: [parameter("req", "request")] }),
        propertyChain("req", "anything"),
      ),
    ).toBe(false);
  });
});

describe("boundarySourcePathOf", () => {
  const off = (path: string[], summary = route([])) =>
    boundarySourcePathOf(summary, GET_INVOICES, {
      type: "input",
      inputRef: "req",
      path,
    });

  it("spells a value from a section the way a read of it is spelled", () => {
    expect(off(["body", "tenantId"])).toEqual(["body", "tenantId"]);
  });

  it("spells a value middleware put on the request as its path off the request", () => {
    expect(off(["auth", "tenantId"])).toEqual(["auth", "tenantId"]);
  });

  it("gives nothing for the request itself", () => {
    expect(off([])).toBeNull();
  });

  it("gives nothing when the sections start from different values", () => {
    const spelling = {
      ...EXPRESS_SPELLING,
      body: { path: ["payload"], saysWhichField: true },
    };
    expect(off(["auth", "tenantId"], route([], spelling))).toBeNull();
  });

  it("spells a parameter that is one field as that field of its part", () => {
    const summary: BehavioralSummary = {
      ...receiver({
        inputs: [
          {
            type: "parameter",
            name: "x_tenant_id",
            position: 0,
            role: "headers",
            field: "x-tenant-id",
            shape: null,
          },
        ],
      }),
      metadata: {
        requestSpelling: {
          headers: { path: ["headers"], saysWhichField: true },
        },
      },
    };
    expect(
      boundarySourcePathOf(summary, GET_INVOICES, {
        type: "input",
        inputRef: "x_tenant_id",
        path: [],
      }),
    ).toEqual(["headers", "x-tenant-id"]);
  });

  it("reads a request the handler is not handed by the word its spelling starts with", () => {
    const summary: BehavioralSummary = {
      ...receiver({ inputs: [] }),
      metadata: {
        requestSpelling: {
          headers: { path: ["request", "headers"], saysWhichField: true },
          params: { path: ["params"], saysWhichField: true },
        },
      },
    };
    const spelled = (inputRef: string, path: string[]) =>
      boundarySourcePathOf(summary, GET_INVOICES, {
        type: "input",
        inputRef,
        path,
      });
    expect([
      spelled("params", ["tenant_id"]),
      spelled("request", ["headers", "X-Tenant-Id"]),
      spelled("session", ["user_id"]),
    ]).toEqual([["params", "tenant_id"], ["headers", "X-Tenant-Id"], null]);
  });

  it("gives nothing for a route whose pack recorded no spelling", () => {
    const summary = receiver({ inputs: [parameter("req", "request")] });
    expect(off(["auth", "tenantId"], summary)).toBeNull();
  });

  it("reads a function-call and a message-bus boundary the way a guard does", () => {
    const call = boundarySourcePathOf(
      receiver({ inputs: [parameter("c", "consumer")] }),
      functionCallBinding({
        transport: "in-process",
        recognition: "code",
        package: "@suss/checker",
      }),
      { type: "input", inputRef: "c", path: ["identity"] },
    );
    const message = boundarySourcePathOf(
      receiver({ inputs: [parameter("event", "event")] }),
      messageBusBinding({
        recognition: "code",
        messageBus: "aws_sqs",
        channel: "orders",
      }),
      { type: "input", inputRef: "event", path: ["orderId"] },
    );
    expect([call, message]).toEqual([["consumer", "identity"], ["orderId"]]);
  });
});

describe("carriesPayloadFor", () => {
  it("says the event parameter for a message-bus boundary", () => {
    const carriesPayload = carriesPayloadFor(
      messageBusBinding({
        recognition: "code",
        messageBus: "aws_sqs",
        channel: "orders",
      }),
    );
    expect(carriesPayload?.(parameter("event", "event"))).toBe(true);
    expect(carriesPayload?.(parameter("ctx", "context"))).toBe(false);
  });

  it("says no input at all for a function-call boundary", () => {
    const carriesPayload = carriesPayloadFor(
      functionCallBinding({
        transport: "in-process",
        recognition: "code",
        package: "@suss/checker",
      }),
    );
    expect(carriesPayload?.(parameter("provider", "provider"))).toBe(false);
  });

  it("has nothing to say for a protocol that never settled it", () => {
    expect(
      carriesPayloadFor(
        restBinding({
          transport: "http",
          method: "GET",
          path: "/invoices",
          recognition: "code",
        }),
      ),
    ).toBeNull();
  });
});

describe("readPathOf", () => {
  it("spells a guard on a parameter the way a read of it is spelled", () => {
    const summary = receiver({ inputs: [parameter("opts", "options")] });
    expect(
      readPathOf(
        summary,
        { type: "input", inputRef: "opts", path: ["stream"] },
        () => false,
      ),
    ).toEqual(["options", "stream"]);
  });

  it("drops the payload's own name, the way a read off it does", () => {
    const summary = receiver({ inputs: [parameter("message", "event")] });
    expect(
      readPathOf(
        summary,
        { type: "input", inputRef: "message", path: ["orderId"] },
        arrivesAsEvent,
      ),
    ).toEqual(["orderId"]);
  });

  it("has no path for the payload taken whole", () => {
    const summary = receiver({ inputs: [parameter("message", "event")] });
    expect(
      readPathOf(
        summary,
        { type: "input", inputRef: "message", path: [] },
        arrivesAsEvent,
      ),
    ).toBeNull();
  });

  it("has no path for a reference to something other than an input", () => {
    const summary = receiver({ inputs: [parameter("message", "event")] });
    expect(
      readPathOf(summary, { type: "state", name: "count" }, arrivesAsEvent),
    ).toBeNull();
  });

  it("has no path for an input the summary never declared", () => {
    const summary = receiver({ inputs: [parameter("message", "event")] });
    expect(
      readPathOf(
        summary,
        { type: "input", inputRef: "nowhere", path: ["id"] },
        arrivesAsEvent,
      ),
    ).toBeNull();
  });
});
