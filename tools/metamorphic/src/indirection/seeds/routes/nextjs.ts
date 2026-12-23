import nextjsFramework from "@suss/packs/nextjs";

import { packageFiles } from "../../library.js";
import { typescriptReader } from "../../readers.js";
import { comparedAsRoute } from "../../routes.js";
import { ROUTE_ORDER } from "./order.js";

import type { Import, Language } from "../../language.js";
import type { Parts } from "../../parts.js";
import type { ProgramSeed } from "../../seed.js";

const LIBRARY = packageFiles(
  "next/server",
  `
export declare class NextRequest extends Request {
  nextUrl: URL;
}
export declare class NextResponse extends Response {
  static json(body: unknown, init?: ResponseInit): NextResponse;
  static next(): NextResponse;
}
`,
);

const RESPONSE: Import = { from: "next/server", names: ["NextResponse"] };

const REQUEST_TYPE: Import = {
  from: "next/server",
  names: ["NextRequest"],
  typeOnly: true,
};

const TYPES: Import = {
  from: "next/server",
  names: ["NextResponse"],
  typeOnly: true,
};

function nextjsParts(language: Language): Parts {
  const forward =
    language.name === "typescript" ? "(request: NextRequest)" : "(request)";
  const forwarded = {
    wrapped: `return ${forward} => other(request);`,
    wrappedImports: [REQUEST_TYPE],
    type: "(request: NextRequest) => Response | Promise<Response>",
    typeImports: [REQUEST_TYPE],
  };
  return {
    language,
    library: LIBRARY,
    main: "items/route",
    order: ROUTE_ORDER,
    objects: {
      request: {
        kind: "given",
        ref: "request",
        type: "NextRequest",
        typeImports: [REQUEST_TYPE],
        usage: {
          inside: "handler",
          use: (request) => `${request}.nextUrl.searchParams.get("id")`,
          gives: "a value",
          method: {
            name: "get",
            use: (get) => `${get}("id")`,
            bound: (request) =>
              `${request}.nextUrl.searchParams.get.bind(${request}.nextUrl.searchParams)`,
          },
        },
      },
      response: {
        kind: "made",
        madeIn: "handler",
        name: "noId",
        value: "new NextResponse(null, { status: 400 })",
        imports: [RESPONSE],
        type: "NextResponse",
        typeImports: [TYPES],
      },
      next: {
        kind: "made",
        madeIn: "middleware",
        name: "goOn",
        value: "NextResponse.next()",
        imports: [RESPONSE],
        type: "NextResponse",
        typeImports: [TYPES],
      },
      handler: {
        kind: "function",
        name: "items",
        imports: [RESPONSE, REQUEST_TYPE],
        ...forwarded,
        func: {
          isAsync: true,
          parameters: [{ name: "request", type: "NextRequest" }],
          body: ({ use }) => `if (!${use.request}) {
  return ${use.response};
}
return NextResponse.json({ id: 1 }, { status: 200 });`,
        },
      },
      middleware: {
        kind: "function",
        name: "guard",
        imports: [RESPONSE, REQUEST_TYPE],
        ...forwarded,
        func: {
          parameters: [{ name: "request", type: "NextRequest" }],
          body: ({ use }) => `if (!request.headers.get("authorization")) {
  return NextResponse.json({ error: "no session" }, { status: 401 });
}
return ${use.next};`,
        },
      },
    },
    uses: [
      { kind: "export", object: "handler", as: "GET" },
      {
        kind: "export",
        object: "middleware",
        as: "middleware",
        module: "../middleware",
      },
    ],
  };
}

export function nextjsSeed(language: Language): ProgramSeed {
  return {
    pack: "nextjs",
    parts: nextjsParts(language),
    read: typescriptReader(() => [nextjsFramework()]),
    ...comparedAsRoute("200", "400", "401"),
  };
}
