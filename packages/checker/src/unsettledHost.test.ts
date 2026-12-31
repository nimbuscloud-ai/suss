import { describe, expect, it } from "vitest";

import {
  restBinding,
  runtimeConfigBinding,
  withHttpMetadata,
  withoutOwnHost,
} from "@suss/behavioral-ir";

import {
  consumer,
  provider,
  recordBody,
  response,
  transition,
} from "./__fixtures__/pairs.js";
import { checkAll } from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

function routeAt(path: string, workspace?: string): BehavioralSummary {
  const base = provider("getItem", [
    transition("t-200", {
      output: response(200, recordBody("id")),
      isDefault: true,
    }),
    transition("t-404", {
      output: response(404, recordBody("error")),
    }),
  ]);
  return {
    ...base,
    location: {
      ...base.location,
      ...(workspace === undefined ? {} : { workspace }),
    },
    identity: {
      ...base.identity,
      boundaryBinding: restBinding({
        transport: "http",
        method: "GET",
        path,
        recognition: "express",
      }),
    },
  };
}

function misreadingCall(
  path: string,
  host?: string,
  name = "fetchTitle",
): BehavioralSummary {
  const base = consumer(name, [
    {
      ...transition("c-200", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
      expectedInput: {
        type: "record",
        properties: { body: recordBody("title") },
      },
    },
  ]);
  return {
    ...base,
    identity: {
      ...base.identity,
      boundaryBinding: restBinding({
        transport: "http",
        method: "GET",
        path,
        recognition: "fetch",
        ...(host === undefined ? {} : { host }),
      }),
    },
  };
}

function openApiRoute(
  path: string,
  servers: string[],
  opts: { doc?: string; field?: string; only200?: boolean } = {},
): BehavioralSummary {
  const field = opts.field ?? "id";
  const base = provider("getItem", [
    transition("t-200", {
      output: response(200, recordBody(field)),
      isDefault: true,
    }),
    ...(opts.only200 === true
      ? []
      : [
          transition("t-404", {
            output: response(404, recordBody("error")),
          }),
        ]),
  ]);
  return {
    ...base,
    location: {
      file: opts.doc ?? "openapi:Shop",
      range: { start: 1, end: 1 },
      exportName: null,
    },
    identity: {
      ...base.identity,
      boundaryBinding: restBinding({
        transport: "http",
        method: "GET",
        path,
        recognition: "openapi",
      }),
    },
    confidence: { source: "derived", level: "high" },
    metadata: withHttpMetadata(base.metadata, {
      declaredContract: {
        framework: "openapi",
        provenance: "derived",
        responses: [
          { statusCode: 200, body: recordBody(field) },
          ...(opts.only200 === true
            ? []
            : [{ statusCode: 404, body: recordBody("error") }]),
        ],
        servers,
      },
    }),
  };
}

function deployedEnv(values: Record<string, string>): BehavioralSummary {
  return {
    kind: "library",
    location: {
      file: "wrangler.toml",
      range: { start: 1, end: 5 },
      exportName: null,
    },
    identity: {
      name: "worker",
      exportPath: null,
      boundaryBinding: runtimeConfigBinding({
        recognition: "wrangler",
        deploymentTarget: "worker",
        instanceName: "worker",
      }),
      deployableUnit: {
        deploymentTarget: "worker",
        instanceName: "worker",
      },
    },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "declared", level: "high" },
    metadata: {
      runtimeContract: {
        envVars: Object.keys(values),
        envVarValues: values,
      },
      codeScope: { kind: "codeUri", path: "src" },
    },
  };
}

describe("unknown written-out host confidence (424)", () => {
  it("lowers findings to low confidence when a call writes out a host not tied to any service in the run", () => {
    const result = checkAll([
      routeAt("/items/:id"),
      misreadingCall("/items/{id}", "api.example.com"),
    ]);

    expect(result.findings.length).toBeGreaterThan(0);
    for (const finding of result.findings) {
      expect(finding.confidence?.level).toBe("low");
      expect(finding.confidence?.reasons).toContain(
        "the call names the host api.example.com, which may be a service in this run, and it isn't known which one",
      );
    }
  });

  it("keeps high confidence for relative paths, localhost/loopback, configured own hosts, OpenAPI servers, and local env-var base mappings", () => {
    // 1. Relative path
    const relative = checkAll([
      routeAt("/items/:id"),
      misreadingCall("/items/{id}"),
    ]);
    expect(relative.findings.some((f) => f.confidence?.level === "high")).toBe(
      true,
    );

    // 2. localhost, loopback and a container's service name
    for (const host of [
      "orders",
      "orders-api:8080",
      "localhost",
      "localhost:3000",
      "127.0.0.1:8000",
      "[::1]:8080",
    ]) {
      const loopback = checkAll([
        routeAt("/items/:id"),
        misreadingCall("/items/{id}", host),
      ]);
      expect(
        loopback.findings.some((f) => f.confidence?.level === "high"),
        host,
      ).toBe(true);
    }

    // 3. Configured project own host (suss.json hosts stripped via withoutOwnHost)
    const call = misreadingCall("/items/{id}", "api.example.com");
    const stripped: BehavioralSummary = {
      ...call,
      identity: {
        ...call.identity,
        boundaryBinding:
          call.identity.boundaryBinding === null
            ? null
            : withoutOwnHost(
                call.identity.boundaryBinding,
                new Set(["api.example.com"]),
              ),
      },
    };
    const configured = checkAll([routeAt("/items/:id"), stripped]);
    expect(
      configured.findings.some((f) => f.confidence?.level === "high"),
    ).toBe(true);

    // 4. Host listed under servers in an OpenAPI spec (both example and public domains)
    for (const host of ["api.example.com", "api.myshop.com"]) {
      const withSpec = checkAll([
        routeAt("/items/:id"),
        openApiRoute("/items/{id}", [host]),
        misreadingCall("/items/{id}", host),
      ]);
      expect(
        withSpec.findings.some((f) => f.confidence?.level === "high"),
        host,
      ).toBe(true);
    }

    // 5. Base URL mapped by environment variable
    const envLocal = checkAll([
      routeAt("/items/:id"),
      misreadingCall("{API_URL}/items/{id}"),
      deployedEnv({ API_URL: "http://orders.internal" }),
    ]);
    expect(envLocal.findings.some((f) => f.confidence?.level === "high")).toBe(
      true,
    );

    // Undeclared public host in deployed env var is lowered, unless declared in OpenAPI servers
    const envPublic = checkAll([
      routeAt("/items/:id"),
      misreadingCall("{API_URL}/items/{id}"),
      deployedEnv({ API_URL: "https://api.payments.com" }),
    ]).findings.filter((f) => f.consumer.summary.includes("fetchTitle"));
    expect(envPublic.length).toBeGreaterThan(0);
    for (const finding of envPublic) {
      expect(finding.confidence?.level).toBe("low");
      expect(finding.confidence?.reasons).toContain(
        "the deployment sets the base URL to the public host api.payments.com, which may be another company's API, and there is no sign that a service in this run serves it",
      );
    }

    const envDeclaredPublic = checkAll([
      routeAt("/items/:id"),
      openApiRoute("/items/{id}", ["api.payments.com"]),
      misreadingCall("{API_URL}/items/{id}"),
      deployedEnv({ API_URL: "https://api.payments.com" }),
    ]).findings.filter((f) => f.consumer.summary.includes("fetchTitle"));
    expect(envDeclaredPublic.some((f) => f.confidence?.level === "high")).toBe(
      true,
    );
  });

  it("also lowers ambiguousProvider when the call writes out an unknown host", () => {
    const result = checkAll([
      routeAt("/items/:id", "orders"),
      routeAt("/items/:id", "catalog"),
      misreadingCall("/items/{id}", "api.example.com"),
    ]);
    const ambiguous = result.findings.find(
      (f) => f.kind === "ambiguousProvider",
    );
    expect(ambiguous?.confidence?.level).toBe("low");
    expect(ambiguous?.confidence?.reasons).toContain(
      "the call names the host api.example.com, which may be a service in this run, and it isn't known which one",
    );
  });

  it("scopes an OpenAPI document's servers host to that document and routes that serve it, not to unrelated routes or other documents", () => {
    // Partner document (/invoices/{id} on api.partner.com) + own server (/items/:id):
    // calls to api.partner.com/items/{id} stay unpaired with the app's /items/:id,
    // while calls to api.partner.com/invoices/{id} pair with partner.yaml at high confidence.
    const partnerUnpaired = checkAll([
      routeAt("/items/:id"),
      openApiRoute("/invoices/{id}", ["api.partner.com"], {
        doc: "openapi:Partner",
        field: "total",
      }),
      misreadingCall("/items/{id}", "api.partner.com"),
    ]);
    expect(partnerUnpaired.pairs).toEqual([]);
    expect(partnerUnpaired.findings).toEqual([]);

    const partnerMatched = checkAll([
      routeAt("/items/:id"),
      openApiRoute("/invoices/{id}", ["api.partner.com"], {
        doc: "openapi:Partner",
        field: "total",
      }),
      misreadingCall("/invoices/{id}", "api.partner.com"),
    ]);
    expect(partnerMatched.pairs.map((p) => p.provider)).toEqual([
      "openapi:Partner::getItem",
    ]);
    expect(
      partnerMatched.findings.some((f) => f.confidence?.level === "high"),
    ).toBe(true);

    // Partner document with a private/reserved host: call to /items/{id} on that host still pairs with /items/:id at low confidence
    const partnerReservedOnAppRoute = checkAll([
      routeAt("/items/:id"),
      openApiRoute("/invoices/{id}", ["partner.example.com"], {
        doc: "openapi:Partner",
        field: "total",
      }),
      misreadingCall("/items/{id}", "partner.example.com"),
    ]);
    expect(partnerReservedOnAppRoute.findings.length).toBeGreaterThan(0);
    for (const finding of partnerReservedOnAppRoute.findings) {
      expect(finding.confidence?.level).toBe("low");
    }

    // Two documents with different hosts and the same path: each call meets only its own document
    const alphaDoc = openApiRoute("/invoices/{id}", ["api.alpha.com"], {
      doc: "openapi:Alpha",
      field: "title",
      only200: true,
    });
    const betaDoc = openApiRoute("/invoices/{id}", ["api.beta.com"], {
      doc: "openapi:Beta",
      field: "total",
      only200: true,
    });
    const callAlpha = misreadingCall(
      "/invoices/{id}",
      "api.alpha.com",
      "callAlpha",
    );
    const callBeta = misreadingCall(
      "/invoices/{id}",
      "api.beta.com",
      "callBeta",
    );
    const twoDocs = checkAll([alphaDoc, betaDoc, callAlpha, callBeta]);
    expect(twoDocs.pairs).toEqual([
      {
        key: "GET /invoices/{id}",
        provider: "openapi:Alpha::getItem",
        consumer: "src/ui/callAlpha.ts::callAlpha",
      },
      {
        key: "GET /invoices/{id}",
        provider: "openapi:Beta::getItem",
        consumer: "src/ui/callBeta.ts::callBeta",
      },
    ]);
    // callAlpha reads `title` (valid on Alpha, invalid on Beta), so only callBeta produces findings!
    expect(twoDocs.findings.length).toBeGreaterThan(0);
    expect(
      twoDocs.findings.every((f) => f.consumer.summary.includes("callBeta")),
    ).toBe(true);
    expect(twoDocs.findings.every((f) => f.confidence?.level === "high")).toBe(
      true,
    );

    // Own document served by code (including a spanning route): routes serving an operation of the document pair at high confidence,
    // while an undocumented code route (/internal/:id) does not inherit the document's public host.
    const ownServed = checkAll([
      routeAt("/items/:id"),
      routeAt("/files/:rest+"),
      routeAt("/internal/:id"),
      openApiRoute("/items/{id}", ["api.myshop.com"], { doc: "openapi:Shop" }),
      openApiRoute("/files/archive/latest", ["api.myshop.com"], {
        doc: "openapi:Shop",
      }),
      misreadingCall("/items/{id}", "api.myshop.com", "callServed"),
      misreadingCall(
        "/files/archive/latest",
        "api.myshop.com",
        "callSpanningServed",
      ),
      misreadingCall("/internal/{id}", "api.myshop.com", "callUndocumented"),
    ]);
    expect(ownServed.pairs.map((p) => p.consumer)).not.toContain(
      "src/ui/callUndocumented.ts::callUndocumented",
    );
    expect(
      ownServed.pairs
        .filter((p) => p.consumer.endsWith("::callServed"))
        .map((p) => p.provider)
        .sort(),
    ).toEqual(["openapi:Shop::getItem", "src/handlers/getItem.ts::getItem"]);
    expect(
      ownServed.pairs
        .filter((p) => p.consumer.endsWith("::callSpanningServed"))
        .map((p) => p.provider)
        .sort(),
    ).toEqual(["openapi:Shop::getItem", "src/handlers/getItem.ts::getItem"]);
  });

  it("leaves a literal client path unpaired against a parameterized route when the host is not known to be that service (411)", () => {
    // Unknown written-out host: stays unpaired and reports unchecked.routes
    const unknown = checkAll([
      routeAt("/items/:id"),
      misreadingCall("/items/7", "api.example.com"),
    ]);
    expect(unknown.pairs).toEqual([]);
    expect(unknown.findings).toEqual([]);
    expect(unknown.unchecked.routes).toEqual([
      {
        consumer: "src/ui/fetchTitle.ts::fetchTitle",
        name: "fetchTitle",
        call: "GET /items/7",
        reason:
          "the call names the host api.example.com, which may be a service in this run, and it isn't known which one",
      },
    ]);

    // Partner document host on an app-only route (hostPair3): both literal and parameterized calls stay completely unpaired
    const hostPair3 = checkAll([
      routeAt("/items/:id"),
      openApiRoute("/invoices/{id}", ["api.partner.com"], {
        doc: "openapi:Partner",
        field: "total",
      }),
      misreadingCall("/items/7", "api.partner.com", "callLiteral"),
      misreadingCall("/items/{id}", "api.partner.com", "callParam"),
    ]);
    expect(hostPair3.pairs).toEqual([]);
    expect(hostPair3.findings).toEqual([]);
    expect(hostPair3.unchecked.routes).toEqual([]);

    // Literal call to the partner document's own operation pairs with that document at high confidence
    const partnerLiteral = checkAll([
      routeAt("/items/:id"),
      openApiRoute("/invoices/{id}", ["api.partner.com"], {
        doc: "openapi:Partner",
        field: "total",
      }),
      misreadingCall("/invoices/7", "api.partner.com"),
    ]);
    expect(partnerLiteral.pairs.map((p) => p.provider)).toEqual([
      "openapi:Partner::getItem",
    ]);
    expect(
      partnerLiteral.findings.some((f) => f.confidence?.level === "high"),
    ).toBe(true);

    // Unread non-loopback host: also stays unpaired against a parameterized route
    const dynamic = checkAll([
      routeAt("/items/:id"),
      misreadingCall("/items/7", "{remoteHost}"),
    ]);
    expect(dynamic.pairs).toEqual([]);
    expect(dynamic.findings).toEqual([]);

    // Relative path, localhost, and OpenAPI servers host: pairs literal with parameter at high confidence
    for (const summaries of [
      [routeAt("/items/:id"), misreadingCall("/items/7")],
      [routeAt("/items/:id"), misreadingCall("/items/7", "localhost:3000")],
      [
        routeAt("/items/:id"),
        openApiRoute("/items/{id}", ["api.myshop.com"]),
        misreadingCall("/items/7", "api.myshop.com"),
      ],
    ]) {
      const paired = checkAll(summaries);
      expect(paired.pairs.length).toBeGreaterThan(0);
      expect(paired.findings.some((f) => f.confidence?.level === "high")).toBe(
        true,
      );
    }
  });
});
