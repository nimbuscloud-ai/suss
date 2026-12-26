/**
 * What a client reads off the response itself, next to a document that
 * says what the route sends. fetch's `statusText` or httpx's
 * `reason_phrase` says something about the response and nothing about
 * its body, so none of them is a field the body lacks. A field read
 * through the member that gives the body still is one.
 *
 * Every library also gets a member that doesn't exist yet, since a pack
 * can't list what a later version adds.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Project } from "ts-morph";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { quietly } from "./__fixtures__/quietly.js";

import type { Finding } from "@suss/behavioral-ir";

const NOT_THERE_YET = "addedLater";

const DOCUMENT = `openapi: 3.1.0
info: { title: orders, version: "1" }
paths:
  /orders/{id}:
    get:
      operationId: showOrder
      parameters: [{ name: id, in: path, required: true, schema: { type: string } }]
      responses:
        "200": { description: ok, content: { application/json: { schema: { type: object, required: [id], properties: { id: { type: string } } } } } }
        "404": { description: none, content: { application/json: { schema: { type: object, required: [message], properties: { message: { type: string } } } } } }
`;

interface Client {
  language: "typescript" | "python" | "ruby";
  pack: string;
  file: string;
  /** What the project declares, so that suss reads the library's calls. */
  manifest: Record<string, string>;
  header: string;
  /** The members to read, a call written with its parentheses. */
  members: string[];
  /** A function that reads `member` off a refused response and off one that went well. */
  reads: (name: string, member: string) => string;
  /** A function that reads a field the body doesn't have. */
  readsNickname: string;
}

const TSCONFIG = JSON.stringify({
  compilerOptions: {
    target: "ES2022",
    module: "ESNext",
    moduleResolution: "Bundler",
    lib: ["ES2022", "DOM"],
    strict: false,
  },
  include: ["**/*.ts"],
});

function typescriptManifest(
  dependencies: Record<string, string>,
): Record<string, string> {
  return {
    "tsconfig.json": TSCONFIG,
    "package.json": JSON.stringify({ name: "shop", dependencies }),
  };
}

/** Every public member of the platform's `Response`, from TypeScript's own types. */
function membersOfResponse(): string[] {
  const project = new Project({
    useInMemoryFileSystem: true,
    compilerOptions: { lib: ["lib.es2022.d.ts", "lib.dom.d.ts"] },
  });
  const file = project.createSourceFile(
    "response.ts",
    "export declare const response: Response;",
  );
  return file
    .getVariableDeclarationOrThrow("response")
    .getType()
    .getProperties()
    .map((member) =>
      member.getTypeAtLocation(file).getCallSignatures().length > 0
        ? `${member.getName()}()`
        : member.getName(),
    );
}

/** A TypeScript client whose response is an object with `ok` or a status on it. */
function typescriptReads(call: string, refused: string, body: string) {
  return {
    reads: (name: string, member: string) => `
export async function ${name}(id: string) {
  const r = ${call};
  if (${refused}) {
    throw new Error(String(await r.${member}));
  }
  console.log(await r.${member});
  return ${body};
}
`,
    readsNickname: `
export async function readsNickname(id: string) {
  const r = ${call};
  if (${refused}) {
    return null;
  }
  const body = ${body};
  return body.nickname;
}
`,
  };
}

function pythonReads(library: string, refused: string) {
  return {
    reads: (name: string, member: string) => `
def ${name}(id):
    r = ${library}.get(f"https://api.example.com/orders/{id}")
    if ${refused}:
        raise RuntimeError(r.${member})
    print(r.${member})
    return r.json()
`,
    readsNickname: `
def readsNickname(id):
    r = ${library}.get(f"https://api.example.com/orders/{id}")
    if ${refused}:
        return None
    return r.json()["nickname"]
`,
  };
}

function rubyReads(call: string, refused: string) {
  return {
    reads: (name: string, member: string) => `
  def ${name}(id)
    r = ${call}
    raise r.${member}.to_s if ${refused}
    puts r.${member}
    JSON.parse(r.body)
  end
`,
    readsNickname: `
  def readsNickname(id)
    r = ${call}
    return nil if ${refused}
    JSON.parse(r.body)["nickname"]
  end
`,
  };
}

const CLIENTS: Client[] = [
  {
    language: "typescript",
    pack: "fetch",
    file: "src/client.ts",
    manifest: typescriptManifest({}),
    header: "",
    members: membersOfResponse(),
    ...typescriptReads(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: source text for the program under test
      "await fetch(`https://api.example.com/orders/${id}`)",
      "!r.ok",
      "await r.json()",
    ),
  },
  {
    language: "typescript",
    pack: "axios",
    file: "src/client.ts",
    manifest: typescriptManifest({ axios: "^1.0.0" }),
    header: 'import axios from "axios";\n',
    // `AxiosResponse` in axios 1.23.0, apart from `data`.
    members: "status statusText duration headers config request".split(" "),
    ...typescriptReads(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: source text for the program under test
      "await axios.get(`https://api.example.com/orders/${id}`, { validateStatus: () => true })",
      "r.status === 404",
      "r.data",
    ),
  },
  {
    language: "typescript",
    pack: "openapi-fetch",
    file: "src/client.ts",
    manifest: typescriptManifest({ "openapi-fetch": "^0.13.0" }),
    header:
      'import createClient from "openapi-fetch";\nconst client = createClient({ baseUrl: "https://api.example.com" });\n',
    // `FetchResponse` in openapi-fetch 0.17.0, apart from `data`.
    members: ["error", "response"],
    ...typescriptReads(
      'await client.GET("/orders/{id}", { params: { path: { id } } })',
      "r.error",
      "r.data",
    ),
  },
  {
    language: "typescript",
    pack: "hey-api",
    file: "src/client.ts",
    manifest: typescriptManifest({ "@hey-api/client-fetch": "^0.8.0" }),
    header:
      'import { createClient, createConfig } from "@hey-api/client-fetch";\nconst client = createClient(createConfig({ baseUrl: "https://api.example.com" }));\n',
    // `RequestResult` in @hey-api/client-fetch 0.13.1, apart from `data`.
    members: ["error", "request", "response"],
    ...typescriptReads(
      'await client.get({ url: "/orders/{id}", path: { id } })',
      "r.error",
      "r.data",
    ),
  },
  {
    language: "python",
    pack: "httpx",
    file: "app/client.py",
    manifest: { "requirements.txt": "httpx==0.28.1\n" },
    header: "import httpx\n",
    // httpx 0.28.1's `Response`, apart from `json`, `text` and `content`.
    members:
      "charset_encoding close() cookies elapsed encoding has_redirect_location headers history http_version is_closed is_redirect is_stream_consumed iter_bytes() iter_lines() iter_raw() iter_text() links next_request num_bytes_downloaded read() reason_phrase request status_code stream url".split(
        " ",
      ),
    ...pythonReads("httpx", "not r.is_success"),
  },
  {
    language: "python",
    pack: "requests",
    file: "app/client.py",
    manifest: { "requirements.txt": "requests==2.32.3\n" },
    header: "import requests\n",
    // requests 2.32.3's `Response`, apart from `json`, `text` and `content`.
    members:
      "apparent_encoding close() cookies elapsed encoding headers history is_permanent_redirect is_redirect iter_content() iter_lines() links next raw reason request status_code url".split(
        " ",
      ),
    ...pythonReads("requests", "not r.ok"),
  },
  {
    language: "ruby",
    pack: "net-http",
    file: "app/orders_client.rb",
    manifest: { "Gemfile.lock": "GEM\n  specs:\n" },
    header: 'require "net/http"\nrequire "json"\n\nclass OrdersClient',
    // `Net::HTTPResponse` in Ruby's own library, apart from `body`.
    members:
      "code code_type content_length content_type decode_content entity error_type header http_version main_type message msg range read_body read_header response size sub_type to_hash type_params uri value".split(
        " ",
      ),
    ...rubyReads(
      'Net::HTTP.get_response(URI("https://api.example.com/orders/#{id}"))',
      "r.code != '200'",
    ),
  },
  {
    language: "ruby",
    pack: "faraday",
    file: "app/orders_client.rb",
    manifest: {
      "Gemfile.lock":
        "GEM\n  specs:\n    faraday (2.15.1)\n\nDEPENDENCIES\n  faraday\n",
    },
    header: 'require "faraday"\nrequire "json"\n\nclass OrdersClient',
    // Faraday 2.15.1's `Response`, apart from `body`.
    members: "env finished? headers reason_phrase status to_hash url".split(
      " ",
    ),
    ...rubyReads(
      'Faraday.get("https://api.example.com/orders/#{id}")',
      "!r.success?",
    ),
  },
];

let root = "";
beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-response-members-"));
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

/** A function name for a member, which says which member a wrong finding is about. */
const readerOf = (member: string): string =>
  `reads_${member.replace(/\W/g, "")}`;

/** How many pairs a check over the files makes, and the function that each misread finding is about. */
async function check(
  files: Record<string, string>,
  language: Client["language"],
  packs: string[],
): Promise<{ pairs: number; misread: string[] }> {
  const app = fs.mkdtempSync(path.join(root, "app-"));
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(app, file)), { recursive: true });
    fs.writeFileSync(path.join(app, file), text);
  }

  const out = path.join(app, ".out");
  const codes = [
    await quietly([
      ...["extract", "--lang", language, "--dir", app, "--no-cache"],
      ...packs.flatMap((pack) => ["-f", pack]),
      ...["-o", path.join(out, "code.json")],
    ]),
  ];
  if (files["openapi.yaml"] !== undefined) {
    codes.push(
      await quietly([
        ...["contract", "--from", "openapi", path.join(app, "openapi.yaml")],
        ...["-o", path.join(out, "spec.json")],
      ]),
    );
  }
  expect(codes.every((code) => code === 0)).toBe(true);

  const report = path.join(app, "report.json");
  await quietly(["check", "--dir", out, "--json", "-o", report]);
  const { findings, pairs } = JSON.parse(fs.readFileSync(report, "utf8")) as {
    findings: Finding[];
    pairs: unknown[];
  };
  return {
    pairs: pairs.length,
    misread: findings
      .filter((finding) => finding.kind === "misreadProviderResponse")
      .map((finding) => finding.consumer.summary.split("::").pop() ?? ""),
  };
}

/** One client's program next to the document. */
function programOf(client: Client): Record<string, string> {
  const source = [
    client.header,
    ...[...client.members, NOT_THERE_YET].map((member) =>
      client.reads(readerOf(member), member),
    ),
    client.readsNickname,
    client.language === "ruby" ? "end\n" : "",
  ].join("");
  return {
    ...client.manifest,
    [client.file]: source,
    "openapi.yaml": DOCUMENT,
  };
}

describe("a member read off a client's response", () => {
  it("reads fetch's members from TypeScript's own types", () => {
    expect(membersOfResponse()).toEqual(
      expect.arrayContaining(["statusText", "url", "type", "blob()", "json()"]),
    );
  });

  it.each(CLIENTS.map((client) => [client.pack, client] as const))(
    "is never a field the body lacks, for %s, and a field read off the body still is",
    async (_, client) => {
      const { pairs, misread } = await check(
        programOf(client),
        client.language,
        [client.pack],
      );

      expect(pairs).toBe(client.members.length + 2);
      expect(misread).toHaveLength(1);
      expect(misread[0]).toContain("readsNickname");
    },
  );

  it("says nothing about the status text of a refused fetch, next to the route itself", async () => {
    const found = await check(
      {
        ...typescriptManifest({ express: "^5.0.0" }),
        "src/server.ts": `
import express from "express";
const app = express();
const orders = new Map([["1", { id: "1", total: 40 }]]);
app.get("/orders/:id", (req, res) => {
  const order = orders.get(req.params.id);
  if (order === undefined) {
    res.status(404).json({ message: "No such order" });
    return;
  }
  res.json({ id: order.id, total: order.total });
});
app.listen(3000);
`,
        "src/client.ts": `
export async function loadOrder(id: string) {
  const r = await fetch(\`/orders/\${id}\`);
  if (!r.ok) {
    throw new Error(r.statusText);
  }
  return r.json();
}
`,
      },
      "typescript",
      ["fetch", "express"],
    );

    expect(found).toEqual({ pairs: 1, misread: [] });
  });

  it("compares a field read straight off a call that gives the body itself", async () => {
    const found = await check(
      {
        ...typescriptManifest({ "@hey-api/openapi-ts": "^0.64.0" }),
        "openapi.yaml": DOCUMENT,
        "src/client.ts": `
import { OpenAPI, request } from "@hey-api/openapi-ts";
export async function readsNickname(id: string) {
  const order = await request(OpenAPI, {
    method: "GET",
    url: "/orders/{id}",
    path: { id },
  });
  return order.nickname;
}
`,
      },
      "typescript",
      ["hey-api"],
    );

    expect(found).toEqual({ pairs: 1, misread: ["readsNickname"] });
  });
});

/** Two routes, and the second one puts its order under `data`. */
const ORDERS_AND_PAGES = `openapi: 3.1.0
info: { title: orders, version: "1" }
paths:
  /orders/{id}:
    get:
      parameters: [{ name: id, in: path, required: true, schema: { type: string } }]
      responses:
        "200": { description: ok, content: { application/json: { schema: { $ref: "#/components/schemas/Order" } } } }
        "404": { description: none, content: { application/json: { schema: { type: object, properties: { message: { type: string } } } } } }
  /pages/{id}:
    get:
      parameters: [{ name: id, in: path, required: true, schema: { type: string } }]
      responses:
        "200": { description: ok, content: { application/json: { schema: { type: object, required: [data], properties: { data: { $ref: "#/components/schemas/Order" } } } } } }
components:
  schemas:
    Order: { type: object, required: [id], properties: { id: { type: string }, status: { type: string } } }
`;

const HELPERS = `
import axios from "axios";

export function returned(path: string) {
  return fetch(path);
}
export async function awaited(path: string) {
  return await fetch(path);
}
export async function checked(path: string) {
  const r = await fetch(path);
  if (!r.ok) {
    throw new Error(r.statusText);
  }
  return r;
}
export async function oneOfTwo(path: string, body?: string) {
  if (body === undefined) {
    return fetch(path);
  }
  return fetch(path, { method: "PUT", body });
}
export async function triedAgain(path: string) {
  let r = await fetch(path);
  if (r.status === 503) {
    r = await fetch(path);
  }
  return r;
}
export async function fromTwoPlaces(path: string, slowly: boolean) {
  if (slowly) {
    await new Promise((done) => setTimeout(done, 100));
    return fetch(path);
  }
  return fetch(path);
}
export async function throughAnother(path: string) {
  return returned(path);
}
export class Api {
  async method(path: string) {
    return fetch(path);
  }
}
export function axiosResponse(path: string) {
  return axios.get(path);
}

export async function parsed(path: string) {
  const r = await fetch(path);
  return r.json();
}
export async function parsedThroughAnother(path: string) {
  const r = await returned(path);
  return r.json();
}
export async function axiosBody(path: string) {
  const { data } = await axios.get(path);
  return data;
}
export async function underData(path: string) {
  const r = await fetch(path);
  const body = await r.json();
  return body.data;
}

export async function either(path: string, whole: boolean) {
  const r = await fetch(path);
  if (whole) {
    return r;
  }
  return r.json();
}
export async function described(path: string) {
  const r = await fetch(path);
  return { sent: r.ok, code: r.status };
}
`;

/** A caller of a helper that gets a fetch response, which uses three of its members, and one that reads a field the body lacks. */
const getsResponse = (helper: string): string => {
  const call = helper === "method" ? "new Api().method" : helper;
  return `
export async function ${helper}Members(id: string) {
  const r = await ${call}(\`/orders/\${id}\`);
  if (!r.ok) {
    throw new Error(r.statusText);
  }
  return r.json();
}
export async function ${helper}Nickname(id: string) {
  const r = await ${call}(\`/orders/\${id}\`);
  if (r.status === 404) {
    return r.url;
  }
  const order = await r.json();
  return order.nickname;
}
`;
};

/** A caller of a helper that gets the order, which reads what the order has, and one that reads a field it lacks. */
const getsOrder = (helper: string, route = "orders"): string => `
export async function ${helper}Fields(id: string) {
  const order = await ${helper}(\`/${route}/\${id}\`);
  return [order.id, order.status];
}
export async function ${helper}Nickname(id: string) {
  const order = await ${helper}(\`/${route}/\${id}\`);
  return order.nickname;
}
`;

describe("what the caller of a helper reads", () => {
  const RESPONSE = [
    "returned",
    "awaited",
    "checked",
    "oneOfTwo",
    "triedAgain",
    "fromTwoPlaces",
    "throughAnother",
    "method",
  ];

  it("comes off the response or the body, whichever the helper returns", async () => {
    const { misread } = await check(
      {
        ...typescriptManifest({ axios: "^1.23.0" }),
        "openapi.yaml": ORDERS_AND_PAGES,
        "src/api.ts": HELPERS,
        "src/orders.ts": [
          'import { Api, awaited, checked, fromTwoPlaces, oneOfTwo, returned, throughAnother, triedAgain } from "./api";',
          ...RESPONSE.map(getsResponse),
        ].join("\n"),
        "src/bodies.ts": [
          'import { axiosBody, axiosResponse, parsed, parsedThroughAnother, underData } from "./api";',
          getsOrder("parsed"),
          getsOrder("parsedThroughAnother"),
          getsOrder("axiosBody"),
          getsOrder("underData", "pages"),
          `
export async function axiosResponseMembers(id: string) {
  const r = await axiosResponse(\`/orders/\${id}\`);
  return [r.status, r.statusText, r.data.id];
}
export async function axiosResponseNickname(id: string) {
  const r = await axiosResponse(\`/orders/\${id}\`);
  return r.data.nickname;
}
`,
        ].join("\n"),
      },
      "typescript",
      ["fetch", "axios"],
    );

    expect(misread.sort()).toEqual(
      [
        ...RESPONSE,
        "axiosResponse",
        "parsed",
        "parsedThroughAnother",
        "axiosBody",
        "underData",
      ]
        .map((helper) => `${helper}Nickname`)
        .sort(),
    );
  });

  it("isn't compared when suss can't tell what the helper returns", async () => {
    const found = await check(
      {
        ...typescriptManifest({}),
        "openapi.yaml": ORDERS_AND_PAGES,
        "src/api.ts": HELPERS,
        "src/orders.ts": `
import { described, either } from "./api";
export async function asResponse(id: string) {
  const r: any = await either(\`/orders/\${id}\`, true);
  return [r.ok, r.url];
}
export async function asBody(id: string) {
  const order: any = await either(\`/orders/\${id}\`, false);
  return order.nickname;
}
export async function madeUp(id: string) {
  const result = await described(\`/orders/\${id}\`);
  return result.sent;
}
`,
      },
      "typescript",
      ["fetch"],
    );

    // The three callers pair, and so does the helper with one caller.
    expect(found).toEqual({ pairs: 4, misread: [] });
  });
});
