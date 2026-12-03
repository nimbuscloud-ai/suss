import { describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { readHttpMetadata } from "@suss/behavioral-ir";
import { createTestProject } from "@suss/test-project";

import { OPENAPI_FETCH, openapiFetchPack } from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

async function extract(
  files: Record<string, string>,
): Promise<BehavioralSummary[]> {
  const project = createTestProject();
  for (const [name, text] of Object.entries(files)) {
    project.createSourceFile(name, text);
  }
  const adapter = createTypeScriptAdapter({
    project,
    frameworks: [openapiFetchPack()],
  });
  return adapter.extractAll();
}

/** A status test that the status is outside 200 to 299. */
const OUTSIDE_TWO_HUNDREDS = {
  type: "negation",
  operand: {
    type: "compound",
    op: "and",
    operands: [
      expect.objectContaining({
        op: "gte",
        right: { type: "literal", value: 200 },
      }),
      expect.objectContaining({
        op: "lte",
        right: { type: "literal", value: 299 },
      }),
    ],
  },
};

function requestsByName(
  summaries: readonly BehavioralSummary[],
): Record<string, string> {
  const found: Record<string, string> = {};
  for (const summary of summaries) {
    const semantics = summary.identity.boundaryBinding?.semantics;
    if (semantics?.name !== "rest") {
      continue;
    }
    found[summary.identity.name] =
      `${semantics.method ?? "<none>"} ${semantics.path ?? "<none>"}`;
  }
  return found;
}

describe("openapiFetchPack", () => {
  it("reads the call its declaration's example writes", async () => {
    const summaries = await extract({
      "consumer.ts": `import createClient from "openapi-fetch";
        export async function load() { return ${OPENAPI_FETCH.declared.example}; }`,
    });
    expect(summaries[0]?.identity.boundaryBinding?.semantics).toEqual({
      name: "rest",
      method: "GET",
      path: "/orders",
      host: "api.example.com",
    });
  });

  it("reads each verb method as the verb it is named for, with the path template as written", async () => {
    const summaries = await extract({
      "api.ts": `
        import createClient from "openapi-fetch";
        export const ledger = createClient({ baseUrl: "/ledger" });
      `,
      "entries.ts": `
        import { ledger } from "./api";

        export async function listEntries() {
          const { data } = await ledger.GET("/entries", { params: { query: { page: 1 } } });
          return data;
        }

        export async function postEntry(amount: number) {
          return ledger.POST("/entries", { body: { amount } });
        }

        export async function voidEntry(entryId: string) {
          return ledger.DELETE("/entries/{entryId}", { params: { path: { entryId } } });
        }
      `,
    });
    expect(requestsByName(summaries)).toEqual({
      listEntries: "GET /ledger/entries",
      postEntry: "POST /ledger/entries",
      voidEntry: "DELETE /ledger/entries/{entryId}",
    });
  });

  it("reads the named createClient export and the request method, which states its verb", async () => {
    const summaries = await extract({
      "consumer.ts": `
        import { createClient } from "openapi-fetch";
        const vault = createClient({ baseUrl: "https://vault.example.com/v2/" });

        export async function sealVault(vaultId: string) {
          return vault.request("put", "/vaults/{vaultId}/seal", { params: { path: { vaultId } } });
        }
      `,
    });
    expect(summaries[0]?.identity.boundaryBinding?.semantics).toEqual({
      name: "rest",
      method: "PUT",
      path: "/v2/vaults/{vaultId}/seal",
      host: "vault.example.com",
    });
  });

  it("says a refused request comes back with the result, which carries the body as data", async () => {
    const summaries = await extract({
      "consumer.ts": `
        import createClient from "openapi-fetch";
        const pantry = createClient();
        export async function stock() {
          return pantry.GET("/shelves");
        }
      `,
    });
    const metadata = readHttpMetadata(summaries[0] as BehavioralSummary);
    expect(metadata?.failureDelivery).toBe("response");
    expect(metadata?.redirectDelivery).toBe("followed");
  });

  it("reads a test of error, set or destructured, as a test that the status is outside 2xx", async () => {
    const summaries = await extract({
      "consumer.ts": `
        import createClient from "openapi-fetch";
        const pantry = createClient({ baseUrl: "/pantry" });
        export async function countJars() {
          const { data, error } = await pantry.GET("/jars");
          if (error) {
            throw new Error("no jars");
          }
          return data.count;
        }
        export async function countLids() {
          const result = await pantry.GET("/lids");
          if (!result.error) {
            return result.data.count;
          }
          return 0;
        }
      `,
    });
    const firstGuard = (name: string) =>
      summaries.find((one) => one.identity.name === name)?.transitions[0]
        ?.conditions[0];
    expect(firstGuard("countJars")).toMatchObject(OUTSIDE_TWO_HUNDREDS);
    expect(firstGuard("countLids")).toMatchObject({
      type: "negation",
      operand: OUTSIDE_TWO_HUNDREDS,
    });
    expect(
      readHttpMetadata(summaries[0] as BehavioralSummary)?.successAccessors,
    ).toBeUndefined();
  });

  it("reads a null check of error, written either way round, as a test of the status", async () => {
    const summaries = await extract({
      "consumer.ts": `
        import createClient from "openapi-fetch";
        const pantry = createClient({ baseUrl: "/pantry" });
        export async function countPots() {
          const result = await pantry.GET("/pots");
          if (result.error !== undefined) {
            throw new Error("no pots");
          }
          return result.data;
        }
        export async function countPans() {
          const { data, error } = await pantry.GET("/pans");
          if (null == error) {
            return data;
          }
          return null;
        }
      `,
    });
    const firstGuard = (name: string) =>
      summaries.find((one) => one.identity.name === name)?.transitions[0]
        ?.conditions[0];
    expect(firstGuard("countPots")).toMatchObject(OUTSIDE_TWO_HUNDREDS);
    expect(firstGuard("countPans")).toMatchObject({
      type: "negation",
      operand: OUTSIDE_TWO_HUNDREDS,
    });
  });

  it("reads a helper's test of error or response.ok as the caller's own, handed the call or a name for it", async () => {
    const summaries = await extract({
      "consumer.ts": `
        import createClient from "openapi-fetch";
        type Result<T> = { data?: T; error?: unknown; response: Response };
        const cellar = createClient({ baseUrl: "/cellar" });
        function uncork<T>(result: Result<T>): T {
          if (result.error !== undefined || !result.response.ok) {
            throw new Error("corked");
          }
          return result.data as T;
        }
        export const readCask = async (id: string) =>
          uncork(await cellar.GET("/casks/{id}", { params: { path: { id } } }));
        export async function readBarrel(id: string) {
          const result = await cellar.GET("/barrels/{id}", { params: { path: { id } } });
          return uncork(result);
        }
      `,
    });
    const thrown = (name: string) =>
      summaries
        .find((one) => one.identity.name === name)
        ?.transitions.find((t) => t.output.type === "throw")?.conditions[0];
    const eitherFailed = {
      type: "compound",
      op: "or",
      operands: [
        OUTSIDE_TWO_HUNDREDS,
        expect.objectContaining({ type: "truthinessCheck", negated: true }),
      ],
    };
    expect(thrown("readCask")).toMatchObject(eitherFailed);
    expect(thrown("readBarrel")).toMatchObject(eitherFailed);
  });

  it("says a function that returns the call hands the response to its caller, and one that reads it does not", async () => {
    const summaries = await extract({
      "consumer.ts": `
        import createClient from "openapi-fetch";
        const cellar = createClient();
        export function bottlesRequest() {
          return cellar.GET("/bottles");
        }
        export async function bottleCount() {
          const { data } = await cellar.GET("/bottles");
          return data.length;
        }
      `,
    });
    const handsBack = (name: string) =>
      readHttpMetadata(
        summaries.find(
          (one) => one.identity.name === name,
        ) as BehavioralSummary,
      )?.handsResponseToCaller;
    expect(handsBack("bottlesRequest")).toBe(true);
    expect(handsBack("bottleCount")).toBeUndefined();
  });

  it("says a function that returns a copy of the result with its own body hands the response to its caller", async () => {
    const summaries = await extract({
      "consumer.ts": `
        import createClient from "openapi-fetch";
        type Result<T> = { data?: T; error?: unknown; response: Response };
        const cellar = createClient({ baseUrl: "/cellar" });
        async function pour<T>(send: () => Promise<Result<T>>): Promise<T> {
          const result = await send();
          if (!result.response.ok) {
            throw new Error("corked");
          }
          return result.data as T;
        }
        export const emptyVat = (id: string) =>
          pour(async () => {
            const result = await cellar.DELETE("/vats/{id}", { params: { path: { id } } });
            return { ...result, data: result.response.status === 204 ? null : result.data };
          });
        export async function sealVat(id: string) {
          const result = await cellar.PUT("/vats/{id}/seal", { params: { path: { id } } });
          return { ...result, error: undefined };
        }
      `,
    });
    const handsBackAt = (method: string) =>
      readHttpMetadata(
        summaries.find(
          (one) =>
            one.identity.boundaryBinding?.semantics.name === "rest" &&
            one.identity.boundaryBinding.semantics.method === method,
        ) as BehavioralSummary,
      )?.handsResponseToCaller;
    expect(handsBackAt("DELETE")).toBe(true);
    expect(handsBackAt("PUT")).toBeUndefined();
  });

  it("leaves a call on a client some other library made alone", async () => {
    const summaries = await extract({
      "consumer.ts": `
        import createClient from "./ownClient";
        const harbor = createClient();
        export async function dock() {
          return harbor.GET("/berths");
        }
      `,
      "ownClient.ts": `
        export default function createClient() {
          return { GET: (path: string) => path };
        }
      `,
    });
    expect(requestsByName(summaries)).toEqual({});
  });

  it("keeps the init an earlier request was given, since every method spreads it into a new object", async () => {
    const summaries = await extract({
      "consumer.ts": `
        import createClient from "openapi-fetch";
        const api = createClient({ baseUrl: "https://api.example.com" });
        export async function twice() {
          const init = { method: "POST" };
          await api.GET("/orders/first", init);
          return api.request(init.method, "/orders/second");
        }
      `,
    });
    expect(
      summaries.map((summary) => {
        const semantics = summary.identity.boundaryBinding?.semantics;
        return semantics?.name === "rest"
          ? `${semantics.method ?? "?"} ${semantics.path}`
          : "";
      }),
    ).toEqual(["GET /orders/first", "POST /orders/second"]);
  });
});
