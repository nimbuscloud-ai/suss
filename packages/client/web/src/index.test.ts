import path from "node:path";

import { describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { readHttpMetadata } from "@suss/behavioral-ir";
import { createFixtureProject, createTestProject } from "@suss/test-project";

import { FETCH, webFetchPack } from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

describe("webFetchPack — pack shape", () => {
  it("declares its requests as one request chain", async () => {
    const pack = webFetchPack();
    expect(pack.name).toBe("fetch");
    expect(pack.discovery).toHaveLength(0);
    expect(pack.requestRecognizers).toHaveLength(1);
    expect(pack.terminals).toHaveLength(2);
    expect(pack.inputMapping.type).toBe("positionalParams");
  });

  it("reads the call its declaration's example writes", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `export async function load() { return ${FETCH.declared.example}; }`,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [webFetchPack()],
    });
    const [summary] = await adapter.extractAll();
    expect(summary?.identity.boundaryBinding?.semantics).toEqual({
      name: "rest",
      method: "GET",
      path: "/orders",
      host: "api.example.com",
    });
  });
});

describe("webFetchPack — integration", () => {
  it("discovers a function that calls fetch() with literal URL", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function getUser(id: string) {
        const res = await fetch("/users/1");
        if (!res.ok) {
          throw new Error("failed");
        }
        return res.json();
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [webFetchPack()],
    });
    const summaries = await adapter.extractAll();
    expect(summaries).toHaveLength(1);
    expect(summaries[0].kind).toBe("client");
    expect(summaries[0].identity.name).toBe("getUser");
    expect(summaries[0].identity.boundaryBinding).toEqual({
      transport: "http",
      semantics: { name: "rest", method: "GET", path: "/users/1" },
      recognition: "fetch",
    });
  });

  it("extracts method from options object", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function createUser(data: any) {
        const res = await fetch("/users", { method: "POST", body: JSON.stringify(data) });
        return res.json();
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [webFetchPack()],
    });
    const summaries = await adapter.extractAll();
    expect(summaries).toHaveLength(1);
    const sem = summaries[0].identity.boundaryBinding?.semantics;
    expect(sem?.name).toBe("rest");
    if (sem?.name === "rest") {
      expect(sem.method).toBe("POST");
      expect(sem.path).toBe("/users");
    }
  });

  it("reads whether one call follows redirects off its options", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      const manual = { redirect: "manual" } as const;

      export async function handBack() {
        return fetch("/login", { redirect: "manual" });
      }

      export async function handBackThroughAName() {
        return fetch("/login", manual);
      }

      export async function follow() {
        return fetch("/login", { redirect: "follow" });
      }

      export async function byDefault() {
        return fetch("/login");
      }
    `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [webFetchPack()],
    });
    const summaries = await adapter.extractAll();
    const deliveryOf = (name: string) =>
      readHttpMetadata(
        summaries.find((s) => s.identity.name === name) as BehavioralSummary,
      )?.redirectDelivery;

    expect([
      deliveryOf("handBack"),
      deliveryOf("handBackThroughAName"),
      deliveryOf("follow"),
      deliveryOf("byDefault"),
    ]).toEqual(["response", "response", "followed", "followed"]);
  });

  it("reads the global through globalThis or window the same as bare fetch", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function proxied() {
        return globalThis.fetch("/proxied", { method: "PUT" });
      }
      export async function fromWindow() {
        return window.fetch("/from-window");
      }
      export async function notAGlobal(api: { fetch: (p: string) => Promise<Response> }) {
        return api.fetch("/not-a-global");
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [webFetchPack()],
    });
    const summaries = await adapter.extractAll();
    expect(
      summaries
        .map((s) => {
          const sem = s.identity.boundaryBinding?.semantics;
          return sem?.name === "rest" ? `${sem.method} ${sem.path}` : null;
        })
        .sort(),
    ).toEqual(["GET /from-window", "PUT /proxied"]);
  });

  it("produces transitions from branches in the consumer function", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function loadData() {
        const res = await fetch("/data");
        if (!res.ok) {
          throw new Error("request failed");
        }
        return res.json();
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [webFetchPack()],
    });
    const summaries = await adapter.extractAll();
    expect(summaries).toHaveLength(1);
    expect(summaries[0].transitions.length).toBeGreaterThanOrEqual(1);
  });

  it("gives the success path a branch when the caller runs off the end", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      declare function toast(message: string): void;
      export async function save() {
        const res = await fetch("/save", { method: "POST" });
        if (!res.ok) {
          toast("failed");
          return;
        }
        toast("saved");
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [webFetchPack()],
    });
    const summaries = await adapter.extractAll();
    const save = summaries.find((s) => s.identity.name === "save");
    expect(save?.transitions.some((t) => t.isDefault)).toBe(true);
  });

  it("branches on a status guard written inside a then callback", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      declare function toast(message: string): void;
      export async function save() {
        await fetch("/save", { method: "POST" }).then(async (res) => {
          if (res.ok) {
            toast("saved");
          } else {
            toast(await res.text());
          }
        });
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [webFetchPack()],
    });
    const summaries = await adapter.extractAll();
    const save = summaries.find((s) => s.identity.name === "save");
    const guarded = (save?.transitions ?? []).filter(
      (t) => t.conditions.length > 0,
    );
    expect(guarded).toHaveLength(2);
    expect(
      guarded.every((t) => JSON.stringify(t.conditions).includes("status")),
    ).toBe(true);
  });

  it("says a function that returns fetch's response hands it to its caller, and one that returns a spread copy does not", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export function fetchKite() {
        return fetch("/kites/1");
      }
      export async function copyKite() {
        const res = await fetch("/kites/2");
        return { ...res };
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [webFetchPack()],
    });
    const summaries = await adapter.extractAll();
    const handsBack = (name: string) =>
      readHttpMetadata(
        summaries.find((s) => s.identity.name === name) as BehavioralSummary,
      )?.handsResponseToCaller;
    expect(handsBack("fetchKite")).toBe(true);
    expect(handsBack("copyKite")).toBeUndefined();
  });

  it("reads a ref the component writes in an effect as state, and one a helper the caller runs writes as unresolved", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "panel.ts",
      `
      declare function useRef(value?: any): { current: any };
      declare function useEffect(run: () => void): void;
      export function Panel(id: string) {
        const latest = useRef(id);
        const kept = useRef();
        useEffect(() => { latest.current = id; });
        function keep(value: string) { kept.current = value; }
        async function onSave() {
          const res = await fetch("/save", { method: "POST" });
          keep(await res.text());
          if (latest.current !== id) { return "stale"; }
          if (kept.current) { return "kept"; }
          return "saved";
        }
        async function onLoad() {
          const res = await fetch("/load");
          if (latest.current !== id) { return "stale"; }
          return res.json();
        }
        return [onSave, onLoad];
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [webFetchPack()],
    });
    const summaries = await adapter.extractAll();
    const conditionsOf = (name: string) =>
      JSON.stringify(
        summaries
          .find((s) => s.identity.name === name)
          ?.transitions.flatMap((t) => t.conditions),
      );
    expect(conditionsOf("onSave")).toContain(
      '{"type":"state","name":"latest"}',
    );
    expect(conditionsOf("onSave")).toContain(
      '{"type":"unresolved","sourceText":"kept"}',
    );
    expect(conditionsOf("onLoad")).toContain(
      '{"type":"state","name":"latest"}',
    );
  });

  it("leaves a ref the handler writes through a helper unresolved", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "panel.ts",
      `
      declare function useRef(value?: any): { current: any };
      function remember(box: { current: any }, id: string) { box.current = id; }
      export function Panel(id: string) {
        const latest = useRef();
        async function load() {
          remember(latest, id);
          const res = await fetch("/load");
          if (latest.current !== id) { return "stale"; }
          return res.json();
        }
        return load;
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [webFetchPack()],
    });
    const summaries = await adapter.extractAll();
    const conditions = JSON.stringify(
      summaries
        .find((s) => s.identity.name === "load")
        ?.transitions.flatMap((t) => t.conditions),
    );
    expect(conditions).toContain('{"type":"unresolved","sourceText":"latest"}');
    expect(conditions).not.toContain('"type":"state"');
  });
});

describe("webFetchPack: a request a branch picks", () => {
  async function clientsOf(name: string): Promise<BehavioralSummary[]> {
    const fixturesDir = path.resolve(
      __dirname,
      "../../../../fixtures/branch-picked-request",
    );
    const project = createFixtureProject(fixturesDir, "client.ts");
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [webFetchPack()],
    });
    return (await adapter.extractAll()).filter(
      (summary) => summary.identity.name === name,
    );
  }

  /** Each client's method, path, and the condition text its `when` has, sorted by path then method. */
  function requestsOf(clients: readonly BehavioralSummary[]) {
    return clients
      .map((client) => {
        const semantics = client.identity.boundaryBinding?.semantics;
        return {
          method: semantics?.name === "rest" ? semantics.method : null,
          path: semantics?.name === "rest" ? semantics.path : null,
          when: client.bindingFrom?.when ?? [],
        };
      })
      .sort(
        (a, b) =>
          String(a.path).localeCompare(String(b.path)) ||
          String(a.method).localeCompare(String(b.method)),
      );
  }

  const id = { type: "input", inputRef: "id", path: [] } as const;
  const sprocketId = {
    type: "derived",
    from: { type: "input", inputRef: "sprocket", path: [] },
    derivation: { type: "propertyAccess", property: "id" },
  } as const;

  it("makes one client per arm of a record a branch picks, with the arm's condition", async () => {
    expect(requestsOf(await clientsOf("saveSprocket"))).toEqual([
      {
        method: "POST",
        path: "/api/sprockets",
        when: [
          {
            type: "negation",
            operand: {
              type: "truthinessCheck",
              subject: sprocketId,
              negated: false,
            },
          },
        ],
      },
      {
        method: "PATCH",
        path: "/api/sprockets/{id}",
        when: [
          { type: "truthinessCheck", subject: sprocketId, negated: false },
        ],
      },
    ]);
  });

  it("makes one client per URL a branch picks under a fixed method", async () => {
    expect(requestsOf(await clientsOf("loadGizmo"))).toEqual([
      {
        method: "GET",
        path: "/api/gizmos",
        when: [
          {
            type: "negation",
            operand: { type: "truthinessCheck", subject: id, negated: false },
          },
        ],
      },
      {
        method: "GET",
        path: "/api/gizmos/{id}",
        when: [{ type: "truthinessCheck", subject: id, negated: false }],
      },
    ]);
  });

  it("makes one client per method a branch picks for a fixed URL", async () => {
    const on = { type: "input", inputRef: "on", path: [] } as const;
    expect(requestsOf(await clientsOf("toggleWidget"))).toEqual([
      {
        method: "DELETE",
        path: "/api/widgets/current",
        when: [
          {
            type: "negation",
            operand: { type: "truthinessCheck", subject: on, negated: false },
          },
        ],
      },
      {
        method: "PUT",
        path: "/api/widgets/current",
        when: [{ type: "truthinessCheck", subject: on, negated: false }],
      },
    ]);
  });

  it("makes one client per arm of a switch, past four arms", async () => {
    const period = { type: "input", inputRef: "period", path: [] } as const;
    const equals = (value: string) => ({
      type: "comparison",
      op: "eq",
      left: period,
      right: { type: "literal", value },
    });
    expect(requestsOf(await clientsOf("fetchReport"))).toEqual([
      { method: "GET", path: "/api/reports/all", when: [] },
      { method: "GET", path: "/api/reports/daily", when: [equals("day")] },
      { method: "GET", path: "/api/reports/monthly", when: [equals("month")] },
      {
        method: "GET",
        path: "/api/reports/weekly",
        when: [
          {
            type: "compound",
            op: "or",
            operands: [equals("week"), equals("fortnight")],
          },
        ],
      },
      { method: "GET", path: "/api/reports/yearly", when: [equals("year")] },
    ]);
  });

  it("keeps one client when the branch changes neither the method nor the URL", async () => {
    expect(requestsOf(await clientsOf("pingDoohickey"))).toEqual([
      { method: "POST", path: "/api/doohickeys/ping", when: [] },
    ]);
  });
});

describe("webFetchPack: a function that makes more than one request", () => {
  async function clientsOf(name: string): Promise<BehavioralSummary[]> {
    const fixturesDir = path.resolve(
      __dirname,
      "../../../../fixtures/two-requests",
    );
    const adapter = createTypeScriptAdapter({
      project: createFixtureProject(fixturesDir, "client.ts"),
      frameworks: [webFetchPack()],
    });
    return (await adapter.extractAll()).filter(
      (summary) => summary.identity.name === name,
    );
  }

  function requestOf(client: BehavioralSummary): string {
    const semantics = client.identity.boundaryBinding?.semantics;
    return semantics?.name === "rest"
      ? `${semantics.method} ${semantics.path}`
      : "";
  }

  it("is a client of each request, in the order the function makes them", async () => {
    const clients = await clientsOf("saveSprocket");
    expect(clients.map(requestOf)).toEqual([
      "POST /api/sprockets",
      "POST /api/sprockets/{id}/notify",
    ]);
  });

  it("is a client of two methods on one path", async () => {
    const clients = await clientsOf("swapGizmo");
    expect(clients.map(requestOf)).toEqual([
      "GET /api/gizmos/{id}",
      "PUT /api/gizmos/{id}",
    ]);
  });

  it("is one client of a request it sends twice", async () => {
    const clients = await clientsOf("pingDoohickey");
    expect(clients.map(requestOf)).toEqual(["POST /api/doohickeys/ping"]);
  });

  it("names each client after its request", async () => {
    const clients = await clientsOf("saveSprocket");
    const named = clients.map((client) =>
      client.identity.id?.slice(client.identity.id.indexOf("saveSprocket")),
    );
    expect(named).toEqual([
      "saveSprocket#POST /api/sprockets",
      "saveSprocket#POST /api/sprockets/{id}/notify",
    ]);
  });
});

describe("webFetchPack: options an earlier request was given", () => {
  async function requestsIn(source: string): Promise<string[]> {
    const project = createTestProject();
    project.createSourceFile("client.ts", source);
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [webFetchPack()],
    });
    return (await adapter.extractAll()).map((summary) => {
      const semantics = summary.identity.boundaryBinding?.semantics;
      return semantics?.name === "rest"
        ? `${semantics.method ?? "?"} ${semantics.path}`
        : "";
    });
  }

  it("keeps their method, since fetch only reads its options", async () => {
    expect(
      await requestsIn(`
        export async function twice() {
          const options = { method: "POST" };
          await fetch("/orders/first", options);
          return fetch("/orders/second", options);
        }
      `),
    ).toEqual(["POST /orders/first", "POST /orders/second"]);
  });

  it("loses it after a call between the two that may change them", async () => {
    expect(
      await requestsIn(`
        declare function audit(options: RequestInit): void;
        export async function audited() {
          const options = { method: "POST" };
          await fetch("/orders/first", options);
          audit(options);
          return fetch("/orders/second", options);
        }
      `),
    ).toEqual(["POST /orders/first", "? /orders/second"]);
  });
});

describe("webFetchPack — fixtures", () => {
  it("says a helper's method comes from its parameter, whose default a caller may replace", async () => {
    const fixturesDir = path.resolve(
      __dirname,
      "../../../../fixtures/request-method-parameter",
    );
    const project = createFixtureProject(fixturesDir, "httpClient.ts");
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [webFetchPack()],
    });
    const summaries = await adapter.extractAll();
    const send = summaries.find((s) => s.identity.name === "send");

    expect(send?.identity.boundaryBinding?.semantics).toEqual({
      name: "rest",
      method: null,
      path: null,
    });
    expect(send?.bindingFrom?.method).toEqual([
      { type: "input", inputRef: "method", path: [] },
    ]);
    expect(
      send?.inputs.map(
        (input) => input.type === "parameter" && [input.name, input.default],
      ),
    ).toEqual([
      ["url", undefined],
      ["method", { type: "literal", value: "GET" }],
      ["body", undefined],
    ]);
  });

  it("sends each caller of a wrapper with the method that caller passes", async () => {
    const fixturesDir = path.resolve(
      __dirname,
      "../../../../fixtures/wrapper-request-method",
    );
    const project = createFixtureProject(fixturesDir, "*.ts");
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [webFetchPack()],
    });
    const summaries = await adapter.extractAll();
    const requestOf = (name: string): string | undefined => {
      const semantics = summaries.find((s) => s.identity.name === name)
        ?.identity.boundaryBinding?.semantics;
      return semantics?.name === "rest"
        ? `${semantics.method} ${semantics.path}`
        : undefined;
    };
    expect({
      listOrders: requestOf("listOrders"),
      createOrder: requestOf("createOrder"),
      cancelOrder: requestOf("cancelOrder"),
      submitOrderForm: requestOf("submitOrderForm"),
      loadCatalog: requestOf("loadCatalog"),
      saveCatalog: requestOf("saveCatalog"),
    }).toEqual({
      listOrders: "GET /orders",
      createOrder: "POST /orders",
      cancelOrder: "DELETE /orders/{id}",
      submitOrderForm: "POST null",
      loadCatalog: "GET /catalog",
      saveCatalog: "PUT /catalog",
    });
  });

  it("summarizes the ALB fixture's client on the order path, not the absolute URL it calls", async () => {
    // fetchOrder.ts calls `fetch("https://shop.example.com/api/orders/123")`.
    // The provider side never gives the scheme or host, so the path is
    // read on its own, and the host goes beside it.
    const fixturesDir = path.resolve(__dirname, "../../../../fixtures/aws-alb");
    const project = createFixtureProject(fixturesDir, "src/client/*.ts");
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [webFetchPack()],
    });
    const summaries = await adapter.extractAll();
    const fetchOrder = summaries.find((s) => s.identity.name === "fetchOrder");
    expect(fetchOrder?.identity.boundaryBinding).toEqual({
      transport: "http",
      semantics: {
        name: "rest",
        method: "GET",
        path: "/api/orders/123",
        host: "shop.example.com",
      },
      recognition: "fetch",
    });
  });
});
