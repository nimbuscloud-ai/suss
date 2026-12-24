/** Clients, and the options they are created with, that the program gets through its own functions. */

import { describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import {
  callsThatMayReturnAnother,
  callsThatReturnIt,
  createTestProject,
} from "@suss/test-project";

import { axiosPack } from "./index.js";

/** Each request `api` makes as `GET host/path`, with `?` for a host suss didn't read. */
async function requestsIn(
  source: string,
  others: Readonly<Record<string, string>> = {},
  pack = axiosPack(),
): Promise<string[]> {
  const project = createTestProject();
  for (const [file, text] of Object.entries(others)) {
    project.createSourceFile(file, text);
  }
  project.createSourceFile(
    "orders.ts",
    `import axios from "axios";
     ${source}
     export async function load() { return api.get("/orders"); }`,
  );
  const summaries = await createTypeScriptAdapter({
    project,
    frameworks: [pack],
  }).extractAll();
  return summaries.flatMap((one) => {
    const semantics = one.identity.boundaryBinding?.semantics;
    return semantics?.name === "rest"
      ? [`${semantics.method} ${semantics.host ?? "?"}${semantics.path}`]
      : [];
  });
}

const OPTIONS = `{ baseURL: "https://billing.example.com/v1" }`;
const READ = ["GET billing.example.com/v1/orders"];

const client = (functions: string, call: string): string => `
  function make() { return axios.create(${OPTIONS}); }
  ${functions}
  const api = ${call};`;

const options = (functions: string, call: string): string => `
  function make() { return ${OPTIONS}; }
  ${functions}
  const api = axios.create(${call});`;

describe("a client that comes through the program's own functions", () => {
  it.each(callsThatReturnIt)(
    "is read with its base through $name",
    async ({ functions, call }) => {
      expect(await requestsIn(client(functions, call))).toEqual(READ);
    },
  );

  it.each(callsThatMayReturnAnother)(
    "isn't given the base through $name",
    async ({ functions, call }) => {
      expect(await requestsIn(client(functions, call))).not.toEqual(READ);
    },
  );

  const WITH_ADDRESS = `
    const make = (base: string) => axios.create({ baseURL: base });
    const made = (base: string) => make(base);`;

  it("has the address the first function was called with", async () => {
    expect(
      await requestsIn(
        `${WITH_ADDRESS} const api = made("https://billing.example.com/v1");`,
      ),
    ).toEqual(READ);
  });

  it("isn't given another client's address when the function is called twice", async () => {
    expect(
      await requestsIn(`${WITH_ADDRESS}
        const api = made("https://billing.example.com/v1");
        export const other = made("https://stock.example.com/v2");`),
    ).toEqual(["GET ?/orders"]);
  });

  it("is read when the functions are in other files", async () => {
    expect(
      await requestsIn('import { made } from "./made"; const api = made();', {
        "make.ts": `import axios from "axios"; export const make = () => axios.create(${OPTIONS});`,
        "made.ts":
          'import { make } from "./make"; export const made = () => make();',
      }),
    ).toEqual(READ);
  });

  it("is read when the pack is told about the function it comes from", async () => {
    const pack = axiosPack({
      factories: [{ module: "./billing", export: "billingClient" }],
    });
    expect(
      await requestsIn(
        'import { billingClient } from "./billing"; const api = billingClient();',
        {
          "billing.ts": `import axios from "axios";
            const make = () => axios.create(${OPTIONS});
            export const billingClient = () => make();`,
        },
        pack,
      ),
    ).toEqual(READ);
  });
});

describe("the options of a client", () => {
  it.each(callsThatReturnIt)(
    "are read through $name",
    async ({ functions, call }) => {
      expect(await requestsIn(options(functions, call))).toEqual(READ);
    },
  );

  it.each(callsThatMayReturnAnother)(
    "aren't taken from one of the returns through $name",
    async ({ functions, call }) => {
      expect(await requestsIn(options(functions, call))).toEqual([
        "GET ?/orders",
      ]);
    },
  );
});
