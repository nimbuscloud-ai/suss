import cloudflareWorkersFramework from "@suss/packs/cloudflare-workers";

import { typescript } from "../../language.js";
import { typescriptReader } from "../../readers.js";
import { comparedAsUnits } from "../../units.js";
import { ROUTE_ORDER } from "./order.js";

import type { Import } from "../../language.js";
import type { ProgramSeed } from "../../seed.js";

const ENV = `declare global {
  interface KVNamespace {
    get(key: string): Promise<string | null>;
  }
}

export interface Env {
  SESSIONS: KVNamespace;
}
`;

const ENV_TYPE: Import = { from: "/env", names: ["Env"], typeOnly: true };

export function cloudflareWorkersSeed(): ProgramSeed {
  return {
    pack: "cloudflare-workers",
    read: typescriptReader(() => [cloudflareWorkersFramework()]),
    ...comparedAsUnits("handler"),
    parts: {
      language: typescript,
      library: { "/app/env.ts": ENV },
      main: "index",
      order: ROUTE_ORDER,
      objects: {
        request: {
          kind: "given",
          ref: "request",
          type: "Request",
          usage: {
            inside: "handler",
            use: (request) => `new URL(${request}.url).searchParams.get("id")`,
            gives: "a value",
          },
        },
        env: {
          kind: "given",
          ref: "env",
          type: "Env",
          typeImports: [ENV_TYPE],
          usage: {
            inside: "handler",
            use: (env) => `${env}.SESSIONS.get("latest")`,
            gives: "a value",
            method: {
              name: "get",
              use: (get) => `${get}("latest")`,
              bound: (env) => `${env}.SESSIONS.get.bind(${env}.SESSIONS)`,
            },
          },
        },
        response: {
          kind: "made",
          madeIn: "handler",
          name: "noId",
          value: "new Response(null, { status: 400 })",
          imports: [],
          type: "Response",
        },
        handler: {
          kind: "function",
          name: "items",
          imports: [ENV_TYPE],
          type: "(request: Request, env: Env) => Promise<Response>",
          typeImports: [ENV_TYPE],
          func: {
            isAsync: true,
            parameters: [
              { name: "request", type: "Request" },
              { name: "env", type: "Env" },
            ],
            body: ({ use }) => `if (!${use.request}) {
  return ${use.response};
}
return Response.json({ latest: await ${use.env} }, { status: 200 });`,
          },
          wrapped:
            "return (request: Request, env: Env) => other(request, env);",
          wrappedImports: [ENV_TYPE],
        },
      },
      uses: [
        {
          kind: "statement",
          text: ({ ref }) => `export default { fetch: ${ref.handler} };`,
        },
      ],
    },
  };
}
