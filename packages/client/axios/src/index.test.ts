import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { readHttpMetadata } from "@suss/behavioral-ir";
import { createFixtureProject, createTestProject } from "@suss/test-project";

import { AXIOS, axiosPack } from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

describe("axiosPack — pack shape", () => {
  it("declares its requests as one request chain, and one more per configured factory", async () => {
    const pack = axiosPack();
    expect(pack.name).toBe("axios");
    expect(pack.languages).toEqual(["typescript", "javascript"]);
    expect(pack.discovery).toHaveLength(0);
    expect(pack.requestRecognizers).toHaveLength(1);
    expect(pack.requestRecognizers?.[0]?.entries).toEqual([
      "get",
      "post",
      "put",
      "delete",
      "patch",
      "head",
      "options",
      "request",
    ]);
    expect(
      axiosPack({ factories: [{ module: "./api", export: "makeApi" }] })
        .requestRecognizers,
    ).toHaveLength(2);
    expect(pack.terminals).toHaveLength(2);
    expect(pack.inputMapping.type).toBe("positionalParams");
  });

  it("reads the call its declaration's example writes", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `import axios from "axios";
      export async function load() { return ${AXIOS.declared.example}; }`,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosPack()],
    });
    const [summary] = await adapter.extractAll();
    expect(summary?.identity.boundaryBinding?.semantics).toEqual({
      name: "rest",
      method: "GET",
      path: "/orders",
      host: "api.example.com",
    });
  });

  it("declares response semantics for axios's AxiosResponse shape", async () => {
    const pack = axiosPack();
    const semantics = pack.responseSemantics ?? [];
    const data = semantics.find((s) => s.name === "data");
    expect(data?.semantics.type).toBe("body");
    const status = semantics.find((s) => s.name === "status");
    expect(status?.semantics.type).toBe("statusCode");
  });

  it("says a refused request rejects rather than coming back as a response", async () => {
    expect(axiosPack().failureDelivery).toBe("exception");
  });
});

describe("a client another file takes from the one that builds it", () => {
  const CREATED = 'axios.create({ baseURL: "/v1" })';
  const REQUIRED = 'const axios = require("axios");';

  it.each([
    [
      "by name",
      `import axios from "axios"; export const api = ${CREATED};`,
      'import { api } from "./api.js"; export async function load() { return api.get("/orders"); }',
    ],
    [
      "off the object it is on in a default export",
      `import axios from "axios"; const api = ${CREATED}; export default { api };`,
      'import clients from "./api.js"; export async function load() { return clients.api.get("/orders"); }',
    ],
    [
      "as module.exports",
      `${REQUIRED} module.exports = ${CREATED};`,
      'const api = require("./api"); async function load() { return api.get("/orders"); } module.exports = { load };',
    ],
    [
      "out of the object it is on in module.exports",
      `${REQUIRED} const api = ${CREATED}; module.exports = { api };`,
      'const { api } = require("./api"); async function load() { return api.get("/orders"); } module.exports = { load };',
    ],
    [
      "off that object in a variable",
      `${REQUIRED} module.exports = { api: ${CREATED} };`,
      'const clients = require("./api"); async function load() { return clients.api.get("/orders"); } module.exports = { load };',
    ],
    [
      "off that object where it is required",
      `${REQUIRED} module.exports = { api: ${CREATED} };`,
      'async function load() { return require("./api").api.get("/orders"); } module.exports = { load };',
    ],
  ])("is read when it is taken %s", async (_way, api, orders) => {
    const project = createTestProject();
    project.createSourceFile("api.js", api);
    project.createSourceFile("orders.js", orders);

    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [axiosPack()],
    }).extractAll();

    expect(
      summaries.map((one) => one.identity.boundaryBinding?.semantics),
    ).toContainEqual(
      expect.objectContaining({ method: "GET", path: "/v1/orders" }),
    );
  });
});

describe("axiosPack — integration", () => {
  it.each([
    'import http from "axios";',
    'const http = require("axios");',
    'const http = require("axios").default;',
    'const { default: http } = require("axios");',
  ])("reads a request after %s", async (load) => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `${load}
      export async function load() { return http.get("https://api.example.com/orders"); }`,
    );
    const [summary] = await createTypeScriptAdapter({
      project,
      frameworks: [axiosPack()],
    }).extractAll();
    expect(summary?.identity.boundaryBinding?.semantics).toMatchObject({
      method: "GET",
      path: "/orders",
    });
  });

  it("discovers axios.get(url) and extracts GET + path from arg 0", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      import axios from "axios";

      export async function getUser(id: string) {
        const res = await axios.get("/users/1");
        return res.data;
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosPack()],
    });
    const summaries = await adapter.extractAll();
    expect(summaries).toHaveLength(1);
    expect(summaries[0].kind).toBe("client");
    expect(summaries[0].identity.name).toBe("getUser");
    expect(readHttpMetadata(summaries[0])?.failureDelivery).toBe("exception");
    expect(readHttpMetadata(summaries[0])?.redirectDelivery).toBe("followed");
    expect(summaries[0].identity.boundaryBinding).toEqual({
      transport: "http",
      semantics: { name: "rest", method: "GET", path: "/users/1" },
      recognition: "axios",
    });
  });

  it("says the method and the host of a helper come from its parameters, and lists them with their defaults", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "httpClient.ts",
      `
      import axios from "axios";

      export function call(url: string, method = "get") {
        return axios({ url, method });
      }

      export function listOrders() {
        return axios({ url: "https://api.example.com/orders", method: "get" });
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosPack()],
    });
    const summaries = await adapter.extractAll();
    const helper = summaries.find((s) => s.identity.name === "call");
    const caller = summaries.find((s) => s.identity.name === "listOrders");

    expect(helper?.bindingFrom).toEqual({
      method: [{ type: "input", inputRef: "method", path: [] }],
      host: [
        {
          type: "derived",
          from: { type: "input", inputRef: "url", path: [] },
          derivation: { type: "propertyAccess", property: "host" },
        },
      ],
    });
    expect(helper?.inputs).toEqual([
      { type: "parameter", name: "url", position: 0, role: "url", shape: null },
      {
        type: "parameter",
        name: "method",
        position: 1,
        role: "method",
        shape: null,
        default: { type: "literal", value: "get" },
      },
    ]);
    expect(caller?.bindingFrom).toBeUndefined();
    expect(caller?.inputs).toEqual([]);
  });

  it("reads maxRedirects off the call's config and off the instance's", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      import axios from "axios";

      const strict = axios.create({ baseURL: "/api", maxRedirects: 0 });

      export async function checkSession() {
        return axios.get("/session", { maxRedirects: 0 });
      }

      export async function login(body: unknown) {
        return axios.post("/login", body, { maxRedirects: 0 });
      }

      export async function loadProfile() {
        return strict.get("/profile");
      }

      export async function loadFeed() {
        return axios.get("/feed", { maxRedirects: 5 });
      }
    `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosPack()],
    });
    const summaries = await adapter.extractAll();
    const deliveryOf = (name: string) =>
      readHttpMetadata(
        summaries.find((s) => s.identity.name === name) as BehavioralSummary,
      )?.redirectDelivery;

    expect([
      deliveryOf("checkSession"),
      deliveryOf("login"),
      deliveryOf("loadProfile"),
      deliveryOf("loadFeed"),
    ]).toEqual(["response", "response", "response", "followed"]);
  });

  it("reads validateStatus off the call's config and off axios.create", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      import axios from "axios";

      const allowAll = () => true;
      const fromCreateNull = axios.create({ baseURL: "/api", validateStatus: null });
      const fromCreateTrue = axios.create({ baseURL: "/api", validateStatus: () => true });
      const fromCreateLt500 = axios.create({ baseURL: "/api", validateStatus: (s) => s < 500 });

      export async function callDefault() {
        return axios.get("/orders");
      }
      export async function callUndefined() {
        return axios.get("/orders", { validateStatus: undefined });
      }
      export async function callOpaque(opts: Record<string, unknown>) {
        return axios.get("/orders", opts);
      }
      export async function callNull() {
        return axios.get("/orders", { validateStatus: null });
      }
      export async function callFalse() {
        return axios.get("/orders", { validateStatus: false as unknown as null });
      }
      export async function callAlwaysTrue() {
        return axios.get("/orders", { validateStatus: () => true });
      }
      export async function callBlockTrue() {
        return axios.get("/orders", { validateStatus: () => { return true; } });
      }
      export async function callNamedTrue() {
        return axios.get("/orders", { validateStatus: allowAll });
      }
      export async function callConfigAlwaysTrue() {
        return axios({ url: "/orders", validateStatus: () => true });
      }
      export async function callLt500() {
        return axios.get("/orders", { validateStatus: (s) => s < 500 });
      }
      export async function callFallthrough() {
        return axios.get("/orders", { validateStatus: (s) => { if (s < 500) return true; } as unknown as (s: number) => boolean });
      }
      export async function callBareReturn() {
        return axios.get("/orders", { validateStatus: (s) => { if (s === 500) return; return true; } as unknown as (s: number) => boolean });
      }
      export async function callAlwaysFalse() {
        return axios.get("/orders", { validateStatus: () => false });
      }
      export async function callParamValidator(fn: (s: number) => boolean) {
        return axios.get("/orders", { validateStatus: fn });
      }
      export async function createNull() {
        return fromCreateNull.get("/orders");
      }
      export async function createTrue() {
        return fromCreateTrue.get("/orders");
      }
      export async function createTrueCallUndefined() {
        return fromCreateTrue.get("/orders", { validateStatus: undefined });
      }
      export async function createTrueCallOpaque(opts: Record<string, unknown>) {
        return fromCreateTrue.get("/orders", opts);
      }
      export async function createLt500() {
        return fromCreateLt500.get("/orders");
      }
      export async function createNullOverriddenByLt500() {
        return fromCreateNull.get("/orders", { validateStatus: (s) => s < 500 });
      }
      export async function createLt500OverriddenByTrue() {
        return fromCreateLt500.get("/orders", { validateStatus: () => true });
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosPack()],
    });
    const summaries = await adapter.extractAll();
    const deliveryOf = (name: string) => {
      const http = readHttpMetadata(
        summaries.find((s) => s.identity.name === name) as BehavioralSummary,
      );
      return http?.failureDeliveryUncertain === true
        ? `${http.failureDelivery}:uncertain`
        : http?.failureDelivery;
    };

    expect({
      callDefault: deliveryOf("callDefault"),
      callUndefined: deliveryOf("callUndefined"),
      callOpaque: deliveryOf("callOpaque"),
      callNull: deliveryOf("callNull"),
      callFalse: deliveryOf("callFalse"),
      callAlwaysTrue: deliveryOf("callAlwaysTrue"),
      callBlockTrue: deliveryOf("callBlockTrue"),
      callNamedTrue: deliveryOf("callNamedTrue"),
      callConfigAlwaysTrue: deliveryOf("callConfigAlwaysTrue"),
      callLt500: deliveryOf("callLt500"),
      callFallthrough: deliveryOf("callFallthrough"),
      callBareReturn: deliveryOf("callBareReturn"),
      callAlwaysFalse: deliveryOf("callAlwaysFalse"),
      callParamValidator: deliveryOf("callParamValidator"),
      createNull: deliveryOf("createNull"),
      createTrue: deliveryOf("createTrue"),
      createTrueCallUndefined: deliveryOf("createTrueCallUndefined"),
      createTrueCallOpaque: deliveryOf("createTrueCallOpaque"),
      createLt500: deliveryOf("createLt500"),
      createNullOverriddenByLt500: deliveryOf("createNullOverriddenByLt500"),
      createLt500OverriddenByTrue: deliveryOf("createLt500OverriddenByTrue"),
    }).toEqual({
      callDefault: "exception",
      callUndefined: "exception",
      callOpaque: "exception",
      callNull: "response",
      callFalse: "response",
      callAlwaysTrue: "response",
      callBlockTrue: "response",
      callNamedTrue: "response",
      callConfigAlwaysTrue: "response",
      callLt500: "exception:uncertain",
      callFallthrough: "exception:uncertain",
      callBareReturn: "exception:uncertain",
      callAlwaysFalse: "exception:uncertain",
      callParamValidator: "exception:uncertain",
      createNull: "response",
      createTrue: "response",
      createTrueCallUndefined: "response",
      createTrueCallOpaque: "exception:uncertain",
      createLt500: "exception:uncertain",
      createNullOverriddenByLt500: "exception:uncertain",
      createLt500OverriddenByTrue: "response",
    });
  });

  it("distinguishes verbs by the called method name", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      import axios from "axios";

      export async function createUser(body: any) {
        const res = await axios.post("/users", body);
        return res.data;
      }

      export async function deleteUser(id: string) {
        await axios.delete("/users/1");
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosPack()],
    });
    const summaries = await adapter.extractAll();

    const post = summaries.find((s) => s.identity.name === "createUser");
    const postSem = post?.identity.boundaryBinding?.semantics;
    expect(postSem?.name).toBe("rest");
    if (postSem?.name === "rest") {
      expect(postSem.method).toBe("POST");
      expect(postSem.path).toBe("/users");
    }

    const del = summaries.find((s) => s.identity.name === "deleteUser");
    const delSem = del?.identity.boundaryBinding?.semantics;
    expect(delSem?.name).toBe("rest");
    if (delSem?.name === "rest") {
      expect(delSem.method).toBe("DELETE");
      expect(delSem.path).toBe("/users/1");
    }
  });

  it("produces transitions for branches in the consumer function", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      import axios from "axios";

      export async function loadUser(id: string) {
        const res = await axios.get("/users/1");
        if (res.status === 404) {
          throw new Error("not found");
        }
        return res.data;
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosPack()],
    });
    const summaries = await adapter.extractAll();
    expect(summaries).toHaveLength(1);
    expect(summaries[0].transitions.length).toBeGreaterThanOrEqual(2);
  });

  it("sends a call on an axios.create() instance under the instance's baseURL", async () => {
    // The dominant production pattern: per-service axios instances
    // created with a baseURL, which the provider's spec states in
    // servers[0].url and both sides have to read the same way.
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      import axios from "axios";

      const api = axios.create({ baseURL: "/api" });

      export async function getUser() {
        return api.get("/users/1");
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosPack()],
    });
    const summaries = await adapter.extractAll();
    expect(summaries).toHaveLength(1);
    expect(summaries[0].identity.name).toBe("getUser");
    expect(summaries[0].identity.boundaryBinding).toEqual({
      transport: "http",
      semantics: { name: "rest", method: "GET", path: "/api/users/1" },
      recognition: "axios",
    });
  });

  it("matches multiple verbs called on the same axios.create() instance", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      import axios from "axios";

      const api = axios.create({ baseURL: "/api" });

      export async function getUser() {
        return api.get("/users/1");
      }

      export async function deleteUser() {
        await api.delete("/users/1");
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosPack()],
    });
    const summaries = await adapter.extractAll();
    expect(summaries).toHaveLength(2);
    const get = summaries.find((s) => s.identity.name === "getUser");
    const getSem = get?.identity.boundaryBinding?.semantics;
    expect(getSem?.name === "rest" ? getSem.method : null).toBe("GET");
    const del = summaries.find((s) => s.identity.name === "deleteUser");
    const delSem = del?.identity.boundaryBinding?.semantics;
    expect(delSem?.name === "rest" ? delSem.method : null).toBe("DELETE");
  });

  it("reads the response of a call on an instance the function around the caller creates", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "panel.ts",
      `
      import axios from "axios";

      export function Panel() {
        const api = axios.create({ baseURL: "/api" });
        async function onSave() {
          const res = await api.get("/items");
          if (res.status === 404) {
            return "missing";
          }
          return "found";
        }
        return onSave;
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosPack()],
    });
    const [save] = await adapter.extractAll();
    expect(save?.transitions[0]?.conditions).toEqual([
      {
        type: "comparison",
        left: {
          type: "derived",
          from: { type: "dependency", name: "api.get", accessChain: [] },
          derivation: { type: "propertyAccess", property: "status" },
        },
        op: "eq",
        right: { type: "literal", value: 404 },
      },
    ]);
  });

  it("says a function that returns a copy of the response with its own data hands the response to its caller", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      import axios from "axios";

      const api = axios.create({ baseURL: "/api" });

      export async function listHives() {
        const res = await api.get("/hives");
        return { ...res, data: res.data.items };
      }

      export async function countHives() {
        const res = await api.get("/hives/count");
        return { ...res, status: 200 };
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosPack()],
    });
    const summaries = await adapter.extractAll();
    const handsBack = (name: string) =>
      readHttpMetadata(
        summaries.find((s) => s.identity.name === name) as BehavioralSummary,
      )?.handsResponseToCaller;
    expect(handsBack("listHives")).toBe(true);
    expect(handsBack("countHives")).toBeUndefined();
  });
});

describe("axiosPack — an instance's baseURL", () => {
  async function pathsOf(
    files: Record<string, string>,
  ): Promise<Record<string, string | null>> {
    const project = createTestProject();
    for (const [name, text] of Object.entries(files)) {
      project.createSourceFile(name, text);
    }
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosPack()],
    });
    const summaries = await adapter.extractAll();
    return Object.fromEntries(
      summaries.map((s) => {
        const semantics = s.identity.boundaryBinding?.semantics;
        return [
          s.identity.name,
          semantics?.name === "rest" ? semantics.path : null,
        ];
      }),
    );
  }

  it("keeps the path of an absolute base and leaves the bare import alone", async () => {
    const found = await pathsOf({
      "consumer.ts": `
        import axios from "axios";

        const api = axios.create({
          baseURL: "https://petstore3.swagger.io/api/v3",
        });

        export async function getPet(petId: number) {
          return api.get(\`/pet/\${petId}\`);
        }

        export async function getHealth() {
          return axios.get("/health");
        }
      `,
    });
    expect(found).toEqual({
      getPet: "/api/v3/pet/{petId}",
      getHealth: "/health",
    });
  });

  it("reads a base written as a constant another file exports", async () => {
    const found = await pathsOf({
      "config.ts": `export const BASE_URL = "/api/v3";`,
      "client.ts": `
        import axios from "axios";
        import { BASE_URL } from "./config";
        export const api = axios.create({ baseURL: BASE_URL });
      `,
      "consumer.ts": `
        import { api } from "./client";
        export async function listPets() {
          return api.get("/pet/findByStatus");
        }
      `,
    });
    expect(found.listPets).toBe("/api/v3/pet/findByStatus");
  });

  it('adds nothing for a base of "/"', async () => {
    const found = await pathsOf({
      "consumer.ts": `
        import axios from "axios";
        const api = axios.create({ baseURL: "/" });
        export async function getPet() {
          return api.get("/pet/1");
        }
      `,
    });
    expect(found.getPet).toBe("/pet/1");
  });

  it("puts a relative path under a base with no path after a slash", async () => {
    const found = await pathsOf({
      "consumer.ts": `
        import axios from "axios";
        const api = axios.create({ baseURL: "https://api.example.com" });
        export async function listOrders() {
          return api.get("orders");
        }
      `,
    });
    expect(found.listOrders).toBe("/orders");
  });

  it("removes dot segments after joining, as the Node adapter's URL parse does", async () => {
    const found = await pathsOf({
      "consumer.ts": `
        import axios from "axios";
        const api = axios.create({ baseURL: "https://api.example.com/v1" });
        export async function listOrders() {
          return api.get("/v2/../orders");
        }
      `,
    });
    expect(found.listOrders).toBe("/v1/orders");
  });

  it("sends an empty path to the base as written", async () => {
    const found = await pathsOf({
      "consumer.ts": `
        import axios from "axios";
        const api = axios.create({ baseURL: "https://api.example.com/v1" });
        export async function listAll() {
          return api.get("");
        }
      `,
    });
    expect(found.listAll).toBe("/v1");
  });

  it("sends each caller of a path-passthrough wrapper under the base", async () => {
    const found = await pathsOf({
      "api-client.ts": `
        import axios from "axios";

        const api = axios.create({
          baseURL: "https://petstore3.swagger.io/api/v3",
        });

        export async function getJson<T>(path: string): Promise<T> {
          const { data } = await api.get(path);
          return data;
        }
      `,
      "consumer.ts": `
        import { getJson } from "./api-client";

        export async function listPets() {
          return getJson<unknown>("/pet/findByStatus");
        }

        export async function getPet(petId: number) {
          return getJson<unknown>(\`/pet/\${petId}\`);
        }
      `,
    });
    expect(found).toEqual({
      getJson: null,
      listPets: "/api/v3/pet/findByStatus",
      getPet: "/api/v3/pet/{petId}",
    });
  });
});

describe("axiosPack — a request written as one config object", () => {
  async function bindingsOf(source: string) {
    const project = createTestProject();
    project.createSourceFile("consumer.ts", source);
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosPack()],
    });
    const summaries = await adapter.extractAll();
    return Object.fromEntries(
      summaries.map((s) => [
        s.identity.name,
        s.identity.boundaryBinding?.semantics,
      ]),
    );
  }

  it("reads the url and method off the object axios itself is called with", async () => {
    const found = await bindingsOf(`
      import axios from "axios";

      export async function createUser(body: unknown) {
        return axios({ url: "/users", method: "post", data: body });
      }

      export async function getUser() {
        return axios({ url: "/users/1" });
      }
    `);
    expect(found).toEqual({
      createUser: { name: "rest", method: "POST", path: "/users" },
      getUser: { name: "rest", method: "GET", path: "/users/1" },
    });
  });

  it("reads the same object through .request and on an instance", async () => {
    const found = await bindingsOf(`
      import axios from "axios";

      const api = axios.create({ baseURL: "/api" });

      export async function listUsers() {
        return axios.request({ url: "/users" });
      }

      export async function deleteUser() {
        return api({ url: "/users/1", method: "delete" });
      }
    `);
    expect(found).toEqual({
      listUsers: { name: "rest", method: "GET", path: "/users" },
      deleteUser: { name: "rest", method: "DELETE", path: "/api/users/1" },
    });
  });

  it("reads a url spread in from an object the evaluator can follow", async () => {
    const found = await bindingsOf(`
      import axios from "axios";

      const base = { url: "/users", method: "put" };

      export async function updateUser() {
        return axios({ ...base, data: {} });
      }
    `);
    expect(found).toEqual({
      updateUser: { name: "rest", method: "PUT", path: "/users" },
    });
  });

  it("leaves the path open when the object comes in as a parameter", async () => {
    const found = await bindingsOf(`
      import axios from "axios";

      const api = axios.create();

      export function request(config: { url: string; method?: string }) {
        return api({ ...config, headers: {} });
      }
    `);
    expect(found.request?.name === "rest" ? found.request.path : "?").toBe(
      null,
    );
  });
});

describe("axiosPack — instance built in another file", () => {
  it("discovers a client boundary through an instance imported from another file", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "client.ts",
      `
      import axios from "axios";
      export const api = axios.create({ baseURL: "/api" });
    `,
    );
    project.createSourceFile(
      "consumer.ts",
      `
      import { api } from "./client";

      export async function getUser(id: string) {
        return api.get(\`/users/\${id}\`);
      }

      export async function deleteUser(id: string) {
        await api.delete(\`/users/\${id}\`);
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosPack()],
    });
    const summaries = await adapter.extractAll();

    const get = summaries.find((s) => s.identity.name === "getUser");
    expect(get?.kind).toBe("client");
    expect(get?.identity.boundaryBinding).toEqual({
      transport: "http",
      semantics: { name: "rest", method: "GET", path: "/api/users/{id}" },
      recognition: "axios",
    });

    const del = summaries.find((s) => s.identity.name === "deleteUser");
    expect(del?.identity.boundaryBinding).toEqual({
      transport: "http",
      semantics: { name: "rest", method: "DELETE", path: "/api/users/{id}" },
      recognition: "axios",
    });
  });

  it("resolves a wrapper method whose body forwards to an instance built in another file", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "client.ts",
      `
      import axios from "axios";
      export const api = axios.create({ baseURL: "/api" });
    `,
    );
    project.createSourceFile(
      "wrapper.ts",
      `
      import { api } from "./client";

      export class Api {
        static get(route: string) {
          return api.get(route);
        }
      }
    `,
    );
    project.createSourceFile(
      "consumer.ts",
      `
      import { Api } from "./wrapper";

      export async function getUser(id: string) {
        return Api.get(\`/users/\${id}\`);
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosPack()],
    });
    const summaries = await adapter.extractAll();

    // The wrapper method itself. Its path is a forwarded parameter, and
    // one caller passes a literal, so the parameter is that literal.
    // Two callers passing different paths would leave it unresolved.
    const wrapper = summaries.find((s) => s.identity.name === "get");
    expect(wrapper).toBeDefined();
    const wrapperSem = wrapper?.identity.boundaryBinding?.semantics;
    expect(wrapperSem?.name === "rest" ? wrapperSem.path : "unset").toBe(
      "/api/users/{id}",
    );

    // The caller, synthesised by wrapper expansion from its own
    // literal-path call site.
    const caller = summaries.find((s) => s.identity.name === "getUser");
    expect(caller).toBeDefined();
    expect(caller?.identity.boundaryBinding).toEqual({
      transport: "http",
      semantics: { name: "rest", method: "GET", path: "/api/users/{id}" },
      recognition: "axios",
    });
    expect(
      (caller?.metadata as { derivedFromWrapper?: { name: string } })
        ?.derivedFromWrapper?.name,
    ).toBe("get");
  });

  it("produces nothing for a call on a subject that never resolves to a known instance", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "client.ts",
      `
      function someOtherFactory() {
        return { get: (url: string) => Promise.resolve(url) };
      }
      export const notAnAxiosInstance = someOtherFactory();
    `,
    );
    project.createSourceFile(
      "consumer.ts",
      `
      import { notAnAxiosInstance } from "./client";

      export async function getUser(id: string) {
        return notAnAxiosInstance.get(\`/users/\${id}\`);
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosPack()],
    });
    const summaries = await adapter.extractAll();

    expect(
      summaries.find((s) => s.identity.name === "getUser"),
    ).toBeUndefined();
  });

  it("honors a configured factory naming a project's own instance-building function", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "apiClient.ts",
      `
      import axios from "axios";
      export function createApiClient() {
        return axios.create({ baseURL: "/api" });
      }
    `,
    );
    project.createSourceFile(
      "client.ts",
      `
      import { createApiClient } from "./apiClient";
      export const api = createApiClient();
    `,
    );
    project.createSourceFile(
      "consumer.ts",
      `
      import { api } from "./client";

      export async function getUser(id: string) {
        return api.get(\`/users/\${id}\`);
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [
        axiosPack({
          factories: [{ module: "./apiClient", export: "createApiClient" }],
        }),
      ],
    });
    const summaries = await adapter.extractAll();

    const summary = summaries.find((s) => s.identity.name === "getUser");
    expect(summary).toBeDefined();
    expect(summary?.identity.boundaryBinding).toEqual({
      transport: "http",
      semantics: { name: "rest", method: "GET", path: "/api/users/{id}" },
      recognition: "axios",
    });
  });

  it("does not recognize a configured factory when the pack isn't told about it", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "apiClient.ts",
      `
      declare function externalFactory(): unknown;
      export function createApiClient() {
        return externalFactory();
      }
    `,
    );
    project.createSourceFile(
      "client.ts",
      `
      import { createApiClient } from "./apiClient";
      export const api = createApiClient();
    `,
    );
    project.createSourceFile(
      "consumer.ts",
      `
      import { api } from "./client";

      export async function getUser(id: string) {
        return api.get(\`/users/\${id}\`);
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosPack()],
    });
    const summaries = await adapter.extractAll();

    expect(
      summaries.find((s) => s.identity.name === "getUser"),
    ).toBeUndefined();
  });

  it("resolves an instance whose creating file aliases the axios import", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "client.ts",
      `
      import ax from "axios";
      export const api = ax.create({ baseURL: "/api" });
    `,
    );
    project.createSourceFile(
      "consumer.ts",
      `
      import { api } from "./client";

      export async function getUser(id: string) {
        return api.get(\`/users/\${id}\`);
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosPack()],
    });
    const summaries = await adapter.extractAll();

    const summary = summaries.find((s) => s.identity.name === "getUser");
    expect(summary).toBeDefined();
    expect(summary?.identity.boundaryBinding).toEqual({
      transport: "http",
      semantics: { name: "rest", method: "GET", path: "/api/users/{id}" },
      recognition: "axios",
    });
  });

  it("honors a configured factory whose module path differs from how a nested consumer writes it", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "apiClient.ts",
      `
      import axios from "axios";
      export function createApiClient() {
        return axios.create({ baseURL: "/api" });
      }
    `,
    );
    project.createSourceFile(
      "nested/dir/consumer.ts",
      `
      import { createApiClient } from "../../apiClient";

      const api = createApiClient();

      export async function getUser(id: string) {
        return api.get(\`/users/\${id}\`);
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [
        axiosPack({
          factories: [{ module: "./apiClient", export: "createApiClient" }],
        }),
      ],
    });
    const summaries = await adapter.extractAll();

    const summary = summaries.find((s) => s.identity.name === "getUser");
    expect(summary).toBeDefined();
    expect(summary?.identity.boundaryBinding).toEqual({
      transport: "http",
      semantics: { name: "rest", method: "GET", path: "/api/users/{id}" },
      recognition: "axios",
    });
  });

  it("still gates a bare-specifier factory by its literal import text", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      import { createApiClient } from "@acme/api-client";

      const api = createApiClient();

      export async function getUser(id: string) {
        return api.get(\`/users/\${id}\`);
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [
        axiosPack({
          factories: [
            { module: "@acme/api-client", export: "createApiClient" },
          ],
        }),
      ],
    });
    const summaries = await adapter.extractAll();

    const summary = summaries.find((s) => s.identity.name === "getUser");
    expect(summary).toBeDefined();
    expect(summary?.identity.boundaryBinding).toEqual({
      transport: "http",
      semantics: { name: "rest", method: "GET", path: "/users/{id}" },
      recognition: "axios",
    });
  });
});

describe("axiosPack — a call whose receiver is itself a call", () => {
  it("matches a method called on what a guarded cached-instance wrapper returns", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      import axios, { AxiosInstance } from "axios";

      let cached: AxiosInstance | null = null;
      function client() {
        if (!cached) {
          cached = axios.create({ baseURL: "/api" });
        }
        return cached;
      }

      export async function getUser() {
        return client().get("/users/1");
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosPack()],
    });
    const summaries = await adapter.extractAll();
    const getUser = summaries.find((s) => s.identity.name === "getUser");
    expect(getUser?.identity.boundaryBinding).toEqual({
      transport: "http",
      semantics: { name: "rest", method: "GET", path: "/api/users/1" },
      recognition: "axios",
    });
  });

  it("matches a method called on what a wrapper returns fresh from axios.create()", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      import axios from "axios";

      function client() {
        return axios.create({ baseURL: "/api" });
      }

      export async function getUser() {
        return client().get("/users/1");
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosPack()],
    });
    const summaries = await adapter.extractAll();
    const getUser = summaries.find((s) => s.identity.name === "getUser");
    expect(getUser?.identity.boundaryBinding).toEqual({
      transport: "http",
      semantics: { name: "rest", method: "GET", path: "/api/users/1" },
      recognition: "axios",
    });
  });

  it("matches a call through a wrapper imported from another file", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "client.ts",
      `
      import axios, { AxiosInstance } from "axios";

      let cached: AxiosInstance | null = null;
      export function client() {
        if (!cached) {
          cached = axios.create({ baseURL: "/api" });
        }
        return cached;
      }
    `,
    );
    project.createSourceFile(
      "consumer.ts",
      `
      import { client } from "./client";

      export async function getUser() {
        return client().get("/users/1");
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosPack()],
    });
    const summaries = await adapter.extractAll();
    const getUser = summaries.find((s) => s.identity.name === "getUser");
    expect(getUser?.identity.boundaryBinding).toEqual({
      transport: "http",
      semantics: { name: "rest", method: "GET", path: "/api/users/1" },
      recognition: "axios",
    });
  });

  it("matches a call on a name a function binds the wrapper's result to", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      import axios, { AxiosInstance } from "axios";

      let cached: AxiosInstance | null = null;
      function client() {
        if (!cached) {
          cached = axios.create({ baseURL: "/api" });
        }
        return cached;
      }

      export async function getUser() {
        const c = client();
        return c.get("/users/1");
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosPack()],
    });
    const summaries = await adapter.extractAll();
    const getUser = summaries.find((s) => s.identity.name === "getUser");
    expect(getUser?.identity.boundaryBinding).toEqual({
      transport: "http",
      semantics: { name: "rest", method: "GET", path: "/api/users/1" },
      recognition: "axios",
    });
  });

  it("matches a call on a module-level name bound to the wrapper's result", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      import axios, { AxiosInstance } from "axios";

      let cached: AxiosInstance | null = null;
      function client() {
        if (!cached) {
          cached = axios.create({ baseURL: "/api" });
        }
        return cached;
      }

      const c = client();

      export async function getUser() {
        return c.get("/users/1");
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosPack()],
    });
    const summaries = await adapter.extractAll();
    const getUser = summaries.find((s) => s.identity.name === "getUser");
    expect(getUser?.identity.boundaryBinding).toEqual({
      transport: "http",
      semantics: { name: "rest", method: "GET", path: "/api/users/1" },
      recognition: "axios",
    });
  });
});

describe("axiosPack — a config an earlier request was given", () => {
  async function requestsIn(source: string): Promise<string[]> {
    const project = createTestProject();
    project.createSourceFile("client.ts", source);
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosPack()],
    });
    return (await adapter.extractAll()).map((summary) => {
      const semantics = summary.identity.boundaryBinding?.semantics;
      return semantics?.name === "rest"
        ? `${semantics.method ?? "?"} ${semantics.path}`
        : "";
    });
  }

  it("keeps its method after a verb, which merges the config into a new object", async () => {
    expect(
      await requestsIn(`
        import axios from "axios";
        export async function afterVerb() {
          const config = { method: "post" };
          await axios.get("/orders/first", config);
          return axios.request({ method: config.method, url: "/orders/second" });
        }
      `),
    ).toEqual(["GET /orders/first", "POST /orders/second"]);
  });

  it("loses it after a call given a URL first, which sets url on the config and whose own path suss doesn't read yet", async () => {
    // axios(url, config) and axios.request(url, config) write the URL into
    // the caller's config, so the pack leaves them unmarked. It reads their
    // method off the URL, which has none, so they send GET.
    expect(
      await requestsIn(`
        import axios from "axios";
        export async function afterUrlFirst() {
          const config = { method: "post" };
          await axios.request("/orders/first", config);
          return axios.request({ method: config.method, url: "/orders/second" });
        }
        export async function afterCall() {
          const config = { method: "post" };
          await axios("/orders/first", config);
          return axios.request({ method: config.method, url: "/orders/second" });
        }
      `),
    ).toEqual(["GET null", "? /orders/second", "GET null", "? /orders/second"]);
  });
});

describe("axiosPack fixtures", () => {
  const fixturesDir = path.resolve(__dirname, "../../../../fixtures/axios");

  // One extraction for the whole file. Every test below asks a
  // different question of the same run, and building the project per
  // test put each one within reach of vitest's timeout.
  let summaries: BehavioralSummary[];

  beforeAll(async () => {
    const project = createFixtureProject(fixturesDir, "*.ts");
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosPack()],
    });
    summaries = await adapter.extractAll();
  }, 90_000);

  it("summarizes a call on the instance a named import brings in", () => {
    const summary = summaries.find((s) => s.identity.name === "getUser");
    expect(summary?.identity.boundaryBinding).toEqual({
      transport: "http",
      semantics: { name: "rest", method: "GET", path: "/api/users/{id}" },
      recognition: "axios",
    });
  });

  it("summarizes a call on the instance a default import brings in", () => {
    const summary = summaries.find((s) => s.identity.name === "listOrders");
    expect(summary?.identity.boundaryBinding).toEqual({
      transport: "http",
      semantics: { name: "rest", method: "GET", path: "/api/v2/orders" },
      recognition: "axios",
    });
  });

  it("summarizes a call on the instance an aliased import brings in", () => {
    const summary = summaries.find((s) => s.identity.name === "createUser");
    expect(summary?.identity.boundaryBinding).toEqual({
      transport: "http",
      semantics: { name: "rest", method: "POST", path: "/api/users" },
      recognition: "axios",
    });
  });

  it("summarizes a call on the instance a barrel re-export brings in", () => {
    const summary = summaries.find((s) => s.identity.name === "getReport");
    expect(summary?.identity.boundaryBinding).toEqual({
      transport: "http",
      semantics: { name: "rest", method: "GET", path: "/api/reports/weekly" },
      recognition: "axios",
    });
  });

  it("keeps the call-site path, and only that, for a dynamic-base instance", () => {
    const summary = summaries.find((s) => s.identity.name === "getSettings");
    // The base URL is a runtime value, so putting it in front of the
    // path would move the boundary to a route nobody serves.
    expect(summary?.identity.boundaryBinding).toEqual({
      transport: "http",
      semantics: { name: "rest", method: "GET", path: "/settings" },
      recognition: "axios",
    });
  });

  it("summarizes one route per construction of a class given its prefix", () => {
    const paths = summaries
      .filter((one) => one.identity.name === "list")
      .map((one) => {
        const semantics = one.identity.boundaryBinding?.semantics;
        return semantics?.name === "rest" ? semantics.path : null;
      })
      .sort();

    expect(paths).toEqual(["/api/orders", "/api/users"]);
  });
});
