import reactRouterFramework from "@suss/packs/react-router";

import { typescript } from "../../language.js";
import { packageFiles } from "../../library.js";
import { typescriptReader } from "../../readers.js";
import { comparedAsRoute } from "../../routes.js";
import { ROUTE_ORDER } from "./order.js";

import type { Import } from "../../language.js";
import type { Parts } from "../../parts.js";
import type { ProgramSeed } from "../../seed.js";

const LIBRARY = packageFiles(
  "react-router",
  `
export interface LoaderFunctionArgs { request: Request; params: Record<string, string | undefined>; }
export declare function data<T>(value: T, init?: number | ResponseInit): T;
export declare function redirect(url: string, init?: number | ResponseInit): Response;
`,
);

const REDIRECT: Import = { from: "react-router", names: ["redirect"] };

const ARGS: Import = {
  from: "react-router",
  names: ["LoaderFunctionArgs"],
  typeOnly: true,
};

// A loader has no route of its own in the summaries, and a status given to
// `data` isn't read, so this loader redirects where the others send a 400.
const REACT_ROUTER: Parts = {
  language: typescript,
  library: LIBRARY,
  main: "routes/items",
  order: ROUTE_ORDER,
  objects: {
    request: {
      kind: "given",
      ref: "request",
      type: "Request",
      usage: {
        inside: "handler",
        use: (request) => `${request}.headers.get("x-id")`,
        gives: "a value",
        method: {
          name: "get",
          use: (get) => `${get}("x-id")`,
          bound: (request) => `${request}.headers.get.bind(${request}.headers)`,
        },
      },
    },
    response: {
      kind: "made",
      madeIn: "handler",
      name: "toSearch",
      value: `redirect("/search", 303)`,
      imports: [REDIRECT],
      type: "Response",
    },
    handler: {
      kind: "function",
      name: "items",
      imports: [ARGS, { from: "react-router", names: ["data", "redirect"] }],
      type: "(args: LoaderFunctionArgs) => unknown",
      typeImports: [ARGS],
      func: {
        isAsync: true,
        parameters: [{ name: "{ request }", type: "LoaderFunctionArgs" }],
        body: ({ use }) => `if (!${use.request}) {
  return ${use.response};
}
return data({ id: 1 });`,
      },
      wrapped: "return (args: LoaderFunctionArgs) => other(args);",
      wrappedImports: [ARGS],
    },
  },
  uses: [{ kind: "export", object: "handler", as: "loader" }],
};

export function reactRouterSeed(): ProgramSeed {
  return {
    pack: "react-router",
    parts: REACT_ROUTER,
    read: typescriptReader(() => [reactRouterFramework()]),
    ...comparedAsRoute("200", "303"),
  };
}
