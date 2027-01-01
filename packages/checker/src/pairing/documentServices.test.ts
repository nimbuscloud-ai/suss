import { describe, expect, it } from "vitest";

import {
  readHttpMetadata,
  restBinding,
  summaryIdentifier,
  withHttpMetadata,
  withSourceDocumentMetadata,
} from "@suss/behavioral-ir";

import {
  consumerWithPath,
  providerWithPath,
  response,
  transition,
} from "../__fixtures__/pairs.js";
import { checkAll } from "../index.js";

import type {
  BehavioralSummary,
  HttpDeclaredContract,
  TypeShape,
} from "@suss/behavioral-ir";

/** Where a summary is: the package's name when its language has one, and its folder in the repository. */
interface Place {
  workspace?: string;
  folder: string;
}

const A: Place = { workspace: "svc-a", folder: "services/a" };
const B: Place = { workspace: "svc-b", folder: "services/b" };
const WEB: Place = { workspace: "web", folder: "services/web" };

function at(summary: BehavioralSummary, place: Place): BehavioralSummary {
  return {
    ...summary,
    location: {
      ...summary.location,
      file: `src/${summary.identity.name}.ts`,
      repository: { name: "shop", path: place.folder },
      ...(place.workspace === undefined ? {} : { workspace: place.workspace }),
    },
  };
}

function bodyWith(field: string): TypeShape {
  return { type: "record", properties: { [field]: { type: "text" } } };
}

/** A route whose 200 response has one field. */
function route(name: string, field: string, place: Place, path = "/health") {
  return at(
    {
      ...providerWithPath(name, "GET", path),
      transitions: [
        transition(`${name}-200`, {
          output: response(200, bodyWith(field)),
          isDefault: true,
        }),
      ],
    },
    place,
  );
}

function client(name: string, place: Place, path = "/health") {
  return at(consumerWithPath(name, "GET", path), place);
}

/** The operation an OpenAPI file declares. A null place is a file no package contains. */
function operation(
  file: string,
  field: string,
  place: Place | null,
  path = "/health",
): BehavioralSummary {
  const label = `openapi:${file}`;
  const metadata = withHttpMetadata(undefined, {
    declaredContract: {
      framework: "openapi",
      provenance: "derived",
      responses: [{ statusCode: 200, body: bodyWith(field) }],
    },
  });
  return {
    kind: "handler",
    location: {
      file: label,
      range: { start: 1, end: 1 },
      exportName: null,
      repository: { name: "shop", path: "" },
    },
    identity: {
      name: `GET ${path}`,
      exportPath: null,
      boundaryBinding: restBinding({
        transport: "http",
        method: "GET",
        path,
        recognition: "openapi",
      }),
    },
    inputs: [],
    transitions: [
      transition(`${file}-200`, {
        output: response(200, bodyWith(field)),
        isDefault: true,
      }),
    ],
    gaps: [],
    confidence: { source: "derived", level: "high" },
    metadata:
      place === null
        ? metadata
        : withSourceDocumentMetadata(metadata, { label, service: place }),
  };
}

/** The same operation, in a document that lists these hosts under `servers`. */
function listing(document: BehavioralSummary, servers: string[]) {
  return {
    ...document,
    metadata: withHttpMetadata(document.metadata, {
      declaredContract: {
        ...(readHttpMetadata(document)
          ?.declaredContract as HttpDeclaredContract),
        servers,
      },
    }),
  };
}

/** A client that writes out the host it calls. */
function clientOf(host: string, name: string, place: Place) {
  const base = client(name, place);
  return {
    ...base,
    identity: {
      ...base.identity,
      boundaryBinding: restBinding({
        transport: "http",
        method: "GET",
        path: "/health",
        recognition: "fetch",
        host,
      }),
    },
  };
}

/** Each pair of a run, a document by its file and code by its name. */
function comparedIn(summaries: BehavioralSummary[]): string[] {
  const names = new Map(
    summaries.map((summary) => [
      summaryIdentifier(summary),
      summary.location.file.startsWith("openapi:")
        ? summary.location.file.slice("openapi:".length)
        : summary.identity.name,
    ]),
  );
  return checkAll(summaries)
    .pairs.map(
      ({ provider, consumer }) =>
        `${names.get(provider)} <-> ${names.get(consumer)}`,
    )
    .sort();
}

function kindsIn(summaries: BehavioralSummary[]): string[] {
  return checkAll(summaries)
    .findings.map(({ kind }) => kind)
    .sort();
}

const DOCUMENT_A = operation("services/a/openapi.yaml", "name", A);
const DOCUMENT_B = operation("services/b/openapi.yaml", "uptime", B);

describe("two services with a document each", () => {
  it("compares each service's code with its own document", () => {
    const run = [
      route("healthA", "name", A),
      client("pingA", A),
      DOCUMENT_A,
      route("healthB", "uptime", B),
      client("pingB", B),
      DOCUMENT_B,
    ];

    expect(comparedIn(run)).toEqual([
      "healthA <-> pingA",
      "healthA <-> services/a/openapi.yaml",
      "healthB <-> pingB",
      "healthB <-> services/b/openapi.yaml",
      "services/a/openapi.yaml <-> pingA",
      "services/b/openapi.yaml <-> pingB",
    ]);
    expect(kindsIn(run)).toEqual([]);
  });

  it("does so when the other service's code isn't in the run", () => {
    const run = [
      route("healthA", "name", A),
      client("pingA", A),
      DOCUMENT_A,
      DOCUMENT_B,
    ];

    expect(comparedIn(run)).toEqual([
      "healthA <-> pingA",
      "healthA <-> services/a/openapi.yaml",
      "services/a/openapi.yaml <-> pingA",
    ]);
    expect(kindsIn(run)).toEqual([]);
  });

  it("still reports a handler that differs from its own document", () => {
    const run = [
      route("healthA", "other", A),
      DOCUMENT_A,
      route("healthB", "uptime", B),
      DOCUMENT_B,
    ];

    expect(kindsIn(run)).toEqual(["providerContractViolation"]);
  });

  it("doesn't call the other operations of a document unimplemented by the wrong service", () => {
    const run = [
      route("healthA", "name", A),
      DOCUMENT_A,
      DOCUMENT_B,
      operation("services/b/openapi.yaml", "id", B, "/orders"),
    ];

    expect(kindsIn(run)).toEqual([]);
  });

  it("leaves the other service's document alone when a service has none", () => {
    const run = [
      route("healthA", "name", A),
      client("pingA", A),
      route("healthB", "uptime", B),
      DOCUMENT_B,
    ];

    expect(comparedIn(run)).toEqual([
      "healthA <-> pingA",
      "healthB <-> services/b/openapi.yaml",
    ]);
  });
});

describe("a client in a service with neither route nor document", () => {
  const load = client("load", WEB);

  it("is compared with the one service that has the route or the document", () => {
    expect(comparedIn([load, route("healthB", "uptime", B)])).toEqual([
      "healthB <-> load",
    ]);
    expect(comparedIn([load, DOCUMENT_B])).toEqual([
      "services/b/openapi.yaml <-> load",
    ]);
  });

  it.each([
    ["by document", [DOCUMENT_A, DOCUMENT_B]],
    [
      "by route and by document",
      [route("healthA", "name", A), DOCUMENT_A, DOCUMENT_B],
    ],
    [
      "by route",
      [
        route("healthA", "name", A),
        DOCUMENT_A,
        route("healthB", "uptime", B),
        DOCUMENT_B,
      ],
    ],
  ])("is ambiguous when two services have it %s", (_, provided) => {
    const { findings, pairs } = checkAll([load, ...provided]);

    expect(pairs.some(({ consumer }) => consumer.includes("load"))).toBe(false);
    expect(findings.map(({ kind }) => kind)).toEqual(["ambiguousProvider"]);
    expect(findings[0]?.description).toContain(
      "2 services serve it (svc-a, svc-b)",
    );
  });
});

describe("two services whose documents each list a host", () => {
  const hostedA = listing(DOCUMENT_A, ["a.shop.com"]);
  const hostedB = listing(DOCUMENT_B, ["b.shop.com"]);
  const services = [
    route("healthA", "name", A),
    hostedA,
    route("healthB", "uptime", B),
    hostedB,
  ];

  it("compares a client in a third package with the one whose host it calls", () => {
    const run = [clientOf("b.shop.com", "load", WEB), ...services];

    expect(comparedIn(run)).toEqual([
      "healthA <-> services/a/openapi.yaml",
      "healthB <-> load",
      "healthB <-> services/b/openapi.yaml",
      "services/b/openapi.yaml <-> load",
    ]);
    expect(kindsIn(run)).toEqual([]);
  });

  it("can't tell which one the same client reaches without a host", () => {
    const run = [client("load", WEB), ...services];

    expect(comparedIn(run)).toEqual([
      "healthA <-> services/a/openapi.yaml",
      "healthB <-> services/b/openapi.yaml",
    ]);
    expect(kindsIn(run)).toEqual(["ambiguousProvider"]);
  });

  it("compares a client in one service that calls the other's host with the other", () => {
    const run = [clientOf("b.shop.com", "askB", A), ...services];

    expect(comparedIn(run).filter((pair) => pair.endsWith("<-> askB"))).toEqual(
      ["healthB <-> askB", "services/b/openapi.yaml <-> askB"],
    );
    expect(comparedIn([clientOf("b.shop.com", "askB", A), hostedA])).toEqual(
      [],
    );
  });

  it("goes by the package when both list the same host", () => {
    const shared = [
      route("healthA", "name", A),
      listing(DOCUMENT_A, ["api.shop.com"]),
      route("healthB", "uptime", B),
      listing(DOCUMENT_B, ["api.shop.com"]),
    ];
    const inside = [clientOf("api.shop.com", "pingA", A), ...shared];
    const outside = [clientOf("api.shop.com", "load", WEB), ...shared];

    expect(
      comparedIn(inside).filter((pair) => pair.endsWith("<-> pingA")),
    ).toEqual(["healthA <-> pingA", "services/a/openapi.yaml <-> pingA"]);
    expect(kindsIn(inside)).toEqual([]);
    expect(kindsIn(outside)).toEqual(["ambiguousProvider"]);
  });

  it("goes by the package when no document lists the host, and says the host isn't known", () => {
    const run = [
      clientOf("api.example.com", "load", WEB),
      DOCUMENT_A,
      DOCUMENT_B,
    ];
    const { findings } = checkAll(run);

    expect(findings.map(({ kind }) => kind)).toEqual(["ambiguousProvider"]);
    expect(findings[0]?.confidence?.level).toBe("low");
  });

  it("compares a handler's own contract with its service's document alone", () => {
    const healthA = route("healthA", "name", A);
    const declaring = {
      ...healthA,
      metadata: withHttpMetadata(healthA.metadata, {
        declaredContract: {
          framework: "ts-rest",
          provenance: "independent",
          responses: [{ statusCode: 200, body: bodyWith("name") }],
        },
      }),
    };

    expect(kindsIn([declaring, hostedA, hostedB])).toEqual([]);
  });

  it("reports an operation that only the other service's route could serve", () => {
    const run = [
      ...services,
      route("itemA", "id", A, "/items/:id"),
      listing(operation("services/b/openapi.yaml", "id", B, "/items/latest"), [
        "b.shop.com",
      ]),
    ];

    expect(kindsIn(run)).toEqual(["contractOperationUnimplemented"]);
  });
});

describe("a document that no service or one service owns", () => {
  it("counts for every service at the top of the repository", () => {
    const run = [
      route("healthA", "name", A),
      client("pingA", A),
      route("healthB", "name", B),
      operation("openapi.yaml", "name", null),
    ];

    expect(comparedIn(run)).toEqual([
      "healthA <-> openapi.yaml",
      "healthA <-> pingA",
      "healthB <-> openapi.yaml",
      "openapi.yaml <-> pingA",
    ]);
  });

  it("is compared with a service's own document there", () => {
    const run = [DOCUMENT_A, operation("openapi.yaml", "other", null)];

    expect(kindsIn(run)).toEqual(["contractDisagreement"]);
  });

  it("is compared with the other document of its service, and with none of another's", () => {
    const second = operation("services/a/v2.yaml", "other", A);

    expect(kindsIn([DOCUMENT_A, second])).toEqual(["contractDisagreement"]);
    expect(kindsIn([DOCUMENT_A, DOCUMENT_B])).toEqual([]);
  });

  it("describes the routes another package of the same service serves", () => {
    const main: Place = { folder: "crates/main" };
    const registry: Place = { folder: "crates/registry" };
    const file = "crates/main/openapi.json";
    const run = [
      route("version", "name", main, "/version"),
      operation(file, "name", main, "/version"),
      route("crate", "name", registry, "/crate"),
      operation(file, "name", main, "/crate"),
    ];

    expect(comparedIn(run)).toEqual([
      "crate <-> crates/main/openapi.json",
      "version <-> crates/main/openapi.json",
    ]);
    expect(kindsIn(run)).toEqual([]);
  });

  it("describes the code of another package when a package has only specs", () => {
    const specs = { workspace: "specs", folder: "services/specs" };
    const run = [
      route("healthA", "name", A),
      client("load", WEB),
      operation("services/specs/openapi.yaml", "other", specs),
    ];

    expect(comparedIn(run)).toEqual([
      "healthA <-> load",
      "healthA <-> services/specs/openapi.yaml",
      "services/specs/openapi.yaml <-> load",
    ]);
  });
});

describe("a copy of another service's document in the client's folder", () => {
  const copy = operation("services/web/specs/b.yaml", "uptime", WEB);

  it("is compared with the client's calls, beside the service they reach", () => {
    const run = [
      client("load", WEB),
      copy,
      route("healthB", "uptime", B),
      DOCUMENT_B,
    ];

    expect(comparedIn(run)).toEqual([
      "healthB <-> load",
      "healthB <-> services/b/openapi.yaml",
      "services/b/openapi.yaml <-> load",
      "services/web/specs/b.yaml <-> load",
    ]);
  });

  it("settles a call that two other services serve", () => {
    const run = [
      client("load", WEB),
      copy,
      route("healthA", "name", A),
      route("healthB", "uptime", B),
    ];

    expect(comparedIn(run)).toContain("services/web/specs/b.yaml <-> load");
    expect(kindsIn(run)).not.toContain("ambiguousProvider");
  });
});

describe("a service whose language has no workspaces", () => {
  const PYTHON: Place = { folder: "services/b" };
  const document = operation("services/b/openapi.yaml", "uptime", PYTHON);

  it("is compared with the document in its folder", () => {
    const run = [
      route("healthA", "name", A),
      client("pingA", A),
      DOCUMENT_A,
      route("healthB", "uptime", PYTHON),
      client("pingB", PYTHON),
      document,
    ];

    expect(comparedIn(run)).toEqual([
      "healthA <-> pingA",
      "healthA <-> services/a/openapi.yaml",
      "healthB <-> services/b/openapi.yaml",
      "services/a/openapi.yaml <-> pingA",
      "services/b/openapi.yaml <-> pingB",
    ]);
    expect(kindsIn(run)).toEqual([]);
  });

  it("still is when nothing says which folder the code is in", () => {
    const unplaced = route("healthB", "uptime", PYTHON);
    const { repository: _, ...location } = unplaced.location;
    const run = [{ ...unplaced, location }, document];

    expect(comparedIn(run)).toEqual(["healthB <-> services/b/openapi.yaml"]);
  });
});
