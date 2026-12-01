import { describe, expect, it } from "vitest";

import { restBinding } from "@suss/behavioral-ir";

import { groupBySharedCause, withRunCauses } from "./causes.js";
import { markedLow } from "./confidence.js";

import type {
  BehavioralSummary,
  Finding,
  FindingCause,
  Transition,
} from "@suss/behavioral-ir";

function route(name: string, transitions: Transition[]): BehavioralSummary {
  return {
    kind: "handler",
    location: {
      file: `app/controllers/${name}_controller.rb`,
      range: { start: 1, end: 20 },
      exportName: name,
    },
    identity: {
      name,
      exportPath: [name],
      boundaryBinding: restBinding({
        transport: "http",
        recognition: "rails",
        method: "GET",
        path: `/${name}`,
      }),
    },
    inputs: [],
    transitions,
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

function grouped(
  findings: Finding[],
  summaries: BehavioralSummary[],
): ReturnType<typeof groupBySharedCause> {
  return groupBySharedCause(withRunCauses(findings, summaries));
}

describe("groupBySharedCause over outcomes", () => {
  const filter = {
    file: "app/controllers/base_controller.rb",
    name: "require_login",
  };
  const FILTER_403 = "require_login:response:403:aaa";

  function forbidden(
    id: string,
    from?: { file: string; name: string },
    line = 15,
  ): Transition {
    return {
      id,
      conditions: [],
      output: {
        type: "response",
        statusCode: { type: "literal", value: 403 },
        body: null,
        headers: {},
      },
      effects: [],
      location: { start: line, end: line },
      isDefault: false,
      ...(from !== undefined ? { metadata: { wrappers: { from } } } : {}),
    };
  }

  function violation(
    summary: BehavioralSummary,
    transitionId: string,
    overrides: Partial<Finding> = {},
  ): Finding {
    return {
      kind: "providerContractViolation",
      boundary: summary.identity.boundaryBinding as Finding["boundary"],
      provider: {
        summary: `${summary.location.file}::${summary.identity.name}`,
        transitionId,
        location: summary.location,
      },
      consumer: {
        summary: `openapi:index.yml::${summary.identity.name}`,
        location: {
          file: "openapi:index.yml",
          range: { start: 0, end: 0 },
          exportName: null,
        },
      },
      description:
        "Handler produces status 403 which the openapi document does not declare",
      severity: "error",
      ...overrides,
    };
  }

  const behindFilter = ["orders", "invoices", "accounts"].map((name) =>
    route(name, [forbidden(FILTER_403, filter)]),
  );

  it("puts a status a filter sends on every route behind it in one group", () => {
    const findings = behindFilter.map((s) => violation(s, FILTER_403));
    const groups = grouped(findings, behindFilter);

    expect(groups).toHaveLength(1);
    expect(groups[0]?.findings.map((f) => f.boundary)).toEqual(
      findings.map((f) => f.boundary),
    );
    expect(groups[0]?.cause).toMatchObject({
      kind: "outcome",
      description:
        "comes from require_login (app/controllers/base_controller.rb:15)",
      location: { ...filter, line: 15 },
    });
  });

  it("keeps a status each route's own body sends apart", () => {
    const own = ["orders", "invoices"].map((name) =>
      route(name, [forbidden(`${name}:response:403:bbb`)]),
    );
    const findings = own.map((s) =>
      violation(s, `${s.identity.name}:response:403:bbb`),
    );

    const groups = grouped(findings, own);

    expect(groups.map((g) => g.cause)).toEqual([null, null]);
  });

  it("keeps two filters of one name in different files apart", () => {
    const elsewhere = route("users", [
      forbidden(FILTER_403, { ...filter, file: "app/controllers/users.rb" }),
    ]);
    const summaries = [...behindFilter, elsewhere];
    const findings = summaries.map((s) => violation(s, FILTER_403));

    const groups = grouped(findings, summaries);

    expect(groups.map((g) => g.findings.length)).toEqual([3, 1]);
  });

  it("keeps two claims about one outcome apart", () => {
    const findings = behindFilter.map((s, i) =>
      violation(s, FILTER_403, {
        description:
          i === 0
            ? "The 403 body has no field error, which the document requires"
            : "Handler produces status 403 which the openapi document does not declare",
      }),
    );

    const groups = grouped(findings, behindFilter);

    expect(groups.map((g) => g.findings.length)).toEqual([1, 2]);
  });

  it("leaves a finding that cites a consumer path on its own", () => {
    const findings = behindFilter.map((s) => {
      const f = violation(s, FILTER_403);
      return { ...f, consumer: { ...f.consumer, transitionId: "ct-1" } };
    });

    const groups = grouped(findings, behindFilter);

    expect(groups).toHaveLength(3);
  });

  it("leaves findings at a single boundary on their own", () => {
    const [orders] = behindFilter as [BehavioralSummary];
    const findings = [
      violation(orders, FILTER_403),
      violation(orders, FILTER_403, {
        consumer: {
          ...violation(orders, FILTER_403).consumer,
          summary: "openapi:other.yml::orders",
        },
      }),
    ];

    const groups = grouped(findings, [orders]);

    expect(groups.map((g) => g.cause)).toEqual([null, null]);
  });

  it("leaves a finding whose transition is not in the run on its own", () => {
    const findings = behindFilter.map((s) => violation(s, FILTER_403));

    const groups = grouped(findings, behindFilter.slice(0, 2));

    expect(groups.map((g) => g.findings.length)).toEqual([2, 1]);
  });

  it("keeps a finding a rule accepted out of the group the others form", () => {
    const findings = behindFilter.map((s, i) =>
      violation(
        s,
        FILTER_403,
        i === 1
          ? { suppressed: { reason: "accepted", effect: "mark" } }
          : undefined,
      ),
    );

    const groups = grouped(findings, behindFilter);

    expect(groups.map((g) => g.findings.length)).toEqual([2, 1]);
    expect(groups.flatMap((g) => g.findings)).toHaveLength(3);
  });

  it("keeps a low-confidence finding out of the group the confident ones form", () => {
    const findings = behindFilter.map((s, i) => {
      const f = violation(s, FILTER_403);
      return i === 2 ? markedLow(f, "part of it went unread") : f;
    });

    const groups = grouped(findings, behindFilter);

    expect(groups.map((g) => g.findings.length)).toEqual([2, 1]);
  });
});

describe("groupBySharedCause over client helpers", () => {
  function caller(name: string): BehavioralSummary {
    return {
      kind: "client",
      location: {
        file: "web/pages.ts",
        range: { start: 10, end: 12 },
        exportName: name,
      },
      identity: {
        name,
        exportPath: [name],
        boundaryBinding: restBinding({
          transport: "http",
          recognition: "fetch",
          method: "GET",
          path: `/${name}`,
        }),
      },
      inputs: [],
      transitions: [],
      gaps: [],
      confidence: { source: "inferred_static", level: "low" },
      metadata: { derivedFromWrapper: { file: "web/api.ts", name: "getJson" } },
    };
  }

  const helper: BehavioralSummary = {
    ...caller("getJson"),
    location: {
      file: "web/api.ts",
      range: { start: 3, end: 9 },
      exportName: "getJson",
    },
    metadata: {},
  };

  function unhandled(provider: BehavioralSummary, consumer: string): Finding {
    return {
      kind: "unhandledProviderCase",
      boundary: provider.identity.boundaryBinding as Finding["boundary"],
      provider: {
        summary: `${provider.location.file}::${provider.identity.name}`,
        transitionId: `${provider.identity.name}:response:404:abc`,
        location: provider.location,
      },
      consumer: {
        summary: `web/pages.ts::${consumer}`,
        location: { ...provider.location, file: "web/pages.ts" },
      },
      description:
        "Provider produces status 404 but no consumer branch handles it",
      severity: "warning",
    };
  }

  it("groups one status the helper leaves unhandled at every call through it", () => {
    const names = ["parcels", "couriers", "depots"];
    const handlers = names.map((name) =>
      route(name, [
        {
          id: `${name}:response:404:abc`,
          conditions: [],
          output: {
            type: "response",
            statusCode: { type: "literal", value: 404 },
            body: null,
            headers: {},
          },
          effects: [],
          location: { start: 5, end: 5 },
          isDefault: false,
        },
      ]),
    );
    const callers = names.map(caller);
    const findings = handlers.map((h, i) =>
      unhandled(h, (callers[i] as BehavioralSummary).identity.name),
    );

    const groups = grouped(findings, [...handlers, ...callers, helper]);

    expect(groups).toHaveLength(1);
    expect(groups[0]?.cause).toMatchObject({
      kind: "handling",
      description:
        "every call through the client helper getJson (web/api.ts:3) shares its handling",
    });
  });

  it("gives the helper's file alone when the run has no summary for it", () => {
    const parcels = route("parcels", []);
    const [finding] = withRunCauses(
      [unhandled(parcels, "parcels")],
      [parcels, caller("parcels")],
    );

    expect(finding?.causes).toEqual([
      expect.objectContaining({
        description:
          "every call through the client helper getJson (web/api.ts) shares its handling",
        location: { file: "web/api.ts", name: "getJson" },
      }),
    ]);
  });

  it("gives the line of the first declaration when a file has two of one name", () => {
    const second: BehavioralSummary = {
      ...helper,
      location: { ...helper.location, range: { start: 40, end: 44 } },
    };
    const parcels = route("parcels", []);
    const [finding] = withRunCauses(
      [unhandled(parcels, "parcels")],
      [parcels, caller("parcels"), helper, second],
    );

    expect(finding?.causes?.[0]?.location).toMatchObject({ line: 3 });
  });
});

describe("groupBySharedCause over causes a pass set", () => {
  function withCauses(name: string, causes: FindingCause[]): Finding {
    const summary = route(name, []);
    return {
      kind: "providerContractViolation",
      boundary: summary.identity.boundaryBinding as Finding["boundary"],
      provider: { summary: `${name}.py::${name}`, location: summary.location },
      consumer: {
        summary: `openapi:spec.yml::${name}`,
        location: summary.location,
      },
      description: `Handler returns a body on status 200 that does not match the declared schema: ${name}`,
      severity: "error",
      causes,
    };
  }

  const shape = (field: string): FindingCause => ({
    kind: "shape",
    key: `shape spec.yml parcel ${field}`,
    description: `${field}: the code may return null`,
  });

  it("groups body findings that differ at exactly the same places", () => {
    const findings = [
      withCauses("parcels", [shape("courier"), shape("depot")]),
      withCauses("couriers", [shape("courier"), shape("depot")]),
    ];

    const groups = groupBySharedCause(findings);

    expect(groups).toHaveLength(1);
    expect(groups[0]?.cause?.description).toBe(
      "courier: the code may return null; depot: the code may return null",
    );
  });

  it.each([
    [4, "; and 1 more cause"],
    [5, "; and 2 more causes"],
  ])(
    "counts the causes past the third when %i explain a group",
    (count, rest) => {
      const places = ["a", "b", "c", "d", "e"].slice(0, count).map(shape);
      const groups = groupBySharedCause([
        withCauses("parcels", places),
        withCauses("couriers", places),
      ]);

      expect(groups[0]?.cause?.description).toBe(
        `a: the code may return null; b: the code may return null; c: the code may return null${rest}`,
      );
    },
  );

  it("puts a finding with two causes in the group more findings share", () => {
    const outcome = (key: string): FindingCause => ({
      kind: "outcome",
      key,
      description: `comes from ${key}`,
    });
    const groups = groupBySharedCause([
      withCauses("parcels", [outcome("rare"), outcome("common")]),
      withCauses("couriers", [outcome("common"), outcome("rare")]),
      withCauses("depots", [outcome("common")]),
    ]);

    expect(groups.map((g) => [g.cause?.key, g.findings.length])).toEqual([
      ["common", 3],
    ]);
  });

  it("keeps the cause a pass set and adds none of its own", () => {
    const given = withCauses("parcels", [shape("courier")]);

    expect(withRunCauses([given], [])).toEqual([given]);
  });

  it("keeps a body finding with a place of its own out of the group", () => {
    const findings = [
      withCauses("parcels", [shape("courier")]),
      withCauses("couriers", [shape("courier")]),
      withCauses("depots", [shape("courier"), shape("label")]),
    ];

    const groups = groupBySharedCause(findings);

    expect(groups.map((g) => g.findings.length)).toEqual([2, 1]);
  });
});
