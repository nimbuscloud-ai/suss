/**
 * One server that sends a title with its 200 and only an error with its
 * 404 and 422, and the ways a client in TypeScript, Python and Ruby keeps
 * the title for a success, end to end. A client that reads the title only
 * after a success gets no finding, wherever it writes the test. One with
 * no test, or with a test for another status, still gets an error.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { checkAll } from "@suss/checker";

import {
  functionOf,
  indented,
  readSmallProject,
  SMALL_CLIENT_LANGUAGES,
} from "./__fixtures__/smallClients.js";

import type { CachedLanguage } from "./__fixtures__/languageRuns.js";

const SERVER = `
from fastapi import FastAPI
from fastapi.responses import JSONResponse

app = FastAPI()


@app.get("/item")
def get_item(mode: str = "ok"):
    if mode == "missing":
        return JSONResponse(status_code=404, content={"error": "not_found"})
    if mode == "invalid":
        return JSONResponse(status_code=422, content={"error": "invalid"})
    return JSONResponse(status_code=200, content={"title": "Widget"})
`;

/** Each route sends a title with its 200, and a second success next to it. */
const SERVER_WITH_SEVERAL_SUCCESSES = `
from fastapi import FastAPI
from fastapi.responses import JSONResponse, Response

app = FastAPI()


@app.get("/item")
def get_item(mode: str = "ok"):
    if mode == "missing":
        return JSONResponse(status_code=404, content={"error": "not_found"})
    if mode == "invalid":
        return JSONResponse(status_code=422, content={"error": "invalid"})
    if mode == "later":
        return JSONResponse(status_code=202, content={"job": "j1"})
    return JSONResponse(status_code=200, content={"title": "Widget"})


@app.get("/created")
def get_created(mode: str = "ok"):
    if mode == "missing":
        return JSONResponse(status_code=404, content={"error": "not_found"})
    if mode == "new":
        return JSONResponse(status_code=201, content={"receipt": "r1"})
    return JSONResponse(status_code=200, content={"title": "Widget"})


@app.get("/empty")
def get_empty(mode: str = "ok"):
    if mode == "missing":
        return JSONResponse(status_code=404, content={"error": "not_found"})
    if mode == "empty":
        return Response(status_code=204)
    return JSONResponse(status_code=200, content={"title": "Widget"})
`;

/** The first two are at high confidence. A `catch` that may handle anything makes the third one low. */
type Reported = "misread" | "unhandled" | "maybeUnhandled" | "otherwise";

/** The bodies of clients, by the name each one gets. */
interface Bodies {
  handles: Record<string, string>;
  reported: Record<string, readonly [body: string, as: Reported]>;
}

interface Client extends Bodies {
  packs: string[];
  file: string;
  header: string;
  /** One client, with NAME and BODY where those go. */
  template: string;
  /** Puts the response in `res`, for a body that doesn't make the request itself. */
  request: string;
}

const CLIENTS: Record<CachedLanguage, Client> = {
  typescript: {
    packs: ["fetch", "axios"],
    file: "client.ts",
    header:
      'import axios from "axios";\nimport { isFailure } from "failures";\ndeclare function show(value: unknown): void;\nfunction no404(r: Response, wanted: boolean) {\n  if (r.status === 404) { throw new Error("missing"); }\n  if (wanted) { show("found"); }\n}\nfunction showsFailure(r: Response) {\n  if (r.status === 404) { throw new Error("missing"); }\n  if (isFailure(r)) { show("failed"); }\n}\nfunction onlyOk(r: Response, wanted: boolean) {\n  if (!r.ok) { throw new Error("failed"); }\n  if (wanted) { show("found"); }\n}',
    template: "export async function NAME(wanted: boolean) {\nBODY\n}\n",
    request: 'const res = await fetch("/item");',
    handles: {
      ternary: "return res.ok ? (await res.json()).title : null;",
      ternaryNegated: "return !res.ok ? null : (await res.json()).title;",
      ternaryOnStatus:
        "return res.status === 200 ? (await res.json()).title : null;",
      ternaryWithAnother:
        "return res.ok && wanted ? (await res.json()).title : null;",
      ternaryInTernary:
        "return res.status === 404 ? null : res.ok ? (await res.json()).title : 1;",
      ternaryBothBodies:
        "const body = await res.json(); return res.ok ? body.title : body.error;",
      argument: "show(res.ok ? (await res.json()).title : null);",
      andOperator: "return res.ok && (await res.json()).title;",
      orOperator: "return !res.ok || (await res.json()).title;",
      andThenNullish:
        "return (res.ok ? (await res.json()).title : undefined) ?? null;",
      andInsideIf:
        "if (res.ok && (await res.json()).title === 'a') { return 1; } return 0;",
      orInsideIf:
        "if (!res.ok || (await res.json()).title !== 'a') { return 0; } return 1;",
      throwsAfterSuccess:
        "if (res.status === 200) { return (await res.json()).title; } throw new Error('failed');",
      returnsAfterSuccess:
        "if (res.status === 200) { return (await res.json()).title; } return null;",
      readsErrorAfterSuccess:
        "if (res.status === 200) { return (await res.json()).title; } throw new Error((await res.json()).error);",
      helperEndsInIf: "onlyOk(res, wanted);\nreturn (await res.json()).title;",
      helperMayTestResponseLast:
        "showsFailure(res);\nreturn (await res.json()).title;",
      catchesAxiosError: `
        try {
          const res = await axios.get("/item");
          return res.data.title;
        } catch (err: any) {
          if (err.response?.status === 404) { return null; }
          throw err;
        }`,
    },
    reported: {
      noTest: ["return wanted ? (await res.json()).title : null;", "unhandled"],
      ternaryOtherStatus: [
        "return res.status === 404 ? null : (await res.json()).title;",
        "misread",
      ],
      ternaryOtherWay: [
        "return res.ok ? null : (await res.json()).title;",
        "misread",
      ],
      andOtherStatus: [
        "return res.status !== 404 && (await res.json()).title;",
        "misread",
      ],
      ternaryMissingField: [
        "return res.ok ? (await res.json()).name : null;",
        "misread",
      ],
      readsTitleAfterSuccess: [
        "if (res.status === 200) { return null; } return (await res.json()).title;",
        "misread",
      ],
      returnsAfterOtherStatus: [
        "if (res.status === 404) { return null; }\nreturn (await res.json()).title;",
        "unhandled",
      ],
      helperOtherStatusEndsInIf: [
        "no404(res, wanted);\nreturn (await res.json()).title;",
        "unhandled",
      ],
      tryAroundFetch: [
        'try { const res = await fetch("/item"); return (await res.json()).title; } catch { return null; }',
        "maybeUnhandled",
      ],
    },
  },
  python: {
    packs: ["requests"],
    file: "client.py",
    header: "import requests",
    template: "def NAME(wanted):\nBODY\n",
    request: 'res = requests.get("http://api/item")',
    handles: {
      ternary: 'return res.json()["title"] if res.ok else None',
      ternaryNegated: 'return None if not res.ok else res.json()["title"]',
      ternaryOnStatus:
        'return res.json()["title"] if res.status_code == 200 else None',
      ternaryWithAnother:
        'return res.json()["title"] if res.ok and wanted else None',
      argument: 'print(res.json()["title"] if res.ok else None)',
      andOperator: 'return res.ok and res.json()["title"]',
      orOperator: 'return not res.ok or res.json()["title"]',
      andInsideIf:
        'if res.ok and res.json()["title"] == "a":\n    return 1\nreturn 0',
      orInsideIf:
        'if not res.ok or res.json()["title"] != "a":\n    return 0\nreturn 1',
      raisesAfterSuccess:
        'if res.status_code == 200:\n    return res.json()["title"]\nraise RuntimeError("failed")',
      catchesHttpError: `try:
    res = requests.get("http://api/item")
    res.raise_for_status()
    return res.json()["title"]
except requests.HTTPError as e:
    if e.response.status_code == 404:
        return None
    raise`,
    },
    reported: {
      noTest: ['return res.json()["title"] if wanted else None', "unhandled"],
      ternaryOtherStatus: [
        'return None if res.status_code == 404 else res.json()["title"]',
        "misread",
      ],
      ternaryOtherWay: [
        'return None if res.ok else res.json()["title"]',
        "misread",
      ],
      andOtherStatus: [
        'return res.status_code != 404 and res.json()["title"]',
        "misread",
      ],
      ternaryMissingField: [
        'return res.json()["name"] if res.ok else None',
        "misread",
      ],
      readsBeforeTheRaise: [
        `try:
    res = requests.get("http://api/item")
    title = res.json()["title"]
    res.raise_for_status()
    return title
except requests.HTTPError as e:
    if e.response.status_code == 404:
        return None
    raise`,
        "misread",
      ],
    },
  },
  ruby: {
    packs: ["faraday", "net-http"],
    file: "client.rb",
    header: 'require "faraday"\nrequire "json"\nrequire "net/http"',
    template: "def NAME(wanted)\nBODY\nend\n",
    request: 'res = Faraday.get("http://api/item")',
    handles: {
      ternary: 'res.success? ? JSON.parse(res.body)["title"] : nil',
      ternaryNegated: '!res.success? ? nil : JSON.parse(res.body)["title"]',
      ternaryOnStatus:
        'res.status == 200 ? JSON.parse(res.body)["title"] : nil',
      ternaryInTernary:
        'res.status == 404 ? nil : (res.success? ? JSON.parse(res.body)["title"] : 1)',
      argument: 'puts(res.success? ? JSON.parse(res.body)["title"] : nil)',
      ifModifier: 'JSON.parse(res.body)["title"] if res.success?',
      unlessModifier: 'JSON.parse(res.body)["title"] unless res.status >= 400',
      andOperator: 'res.success? && JSON.parse(res.body)["title"]',
      andWord: 'res.success? and return JSON.parse(res.body)["title"]\nnil',
      orOperator: '!res.success? || JSON.parse(res.body)["title"]',
      raisesAfterSuccess:
        'return JSON.parse(res.body)["title"] if res.status == 200\nraise "failed"',
      raisesThroughValue: `res = Net::HTTP.get_response(URI("http://api/item"))
res.value
JSON.parse(res.body)["title"]`,
      rescuesFromValue: `res = Net::HTTP.get_response(URI("http://api/item"))
begin
  res.value
rescue Net::HTTPClientException
  return nil
end
JSON.parse(res.body)["title"]`,
    },
    reported: {
      noTest: ['wanted ? JSON.parse(res.body)["title"] : nil', "unhandled"],
      ternaryOtherStatus: [
        'res.status == 404 ? nil : JSON.parse(res.body)["title"]',
        "misread",
      ],
      ternaryOtherWay: [
        'res.success? ? nil : JSON.parse(res.body)["title"]',
        "misread",
      ],
      andOtherStatus: [
        'res.status != 404 && JSON.parse(res.body)["title"]',
        "misread",
      ],
      ternaryMissingField: [
        'res.success? ? JSON.parse(res.body)["name"] : nil',
        "misread",
      ],
      readsBeforeValue: [
        `res = Net::HTTP.get_response(URI("http://api/item"))
title = JSON.parse(res.body)["title"]
res.value
title`,
        "misread",
      ],
      goesOnAfterValue: [
        `res = Net::HTTP.get_response(URI("http://api/item"))
begin
  res.value
rescue StandardError
  puts "failed"
end
JSON.parse(res.body)["title"]`,
        "misread",
      ],
    },
  },
};

const WITH_SEVERAL_SUCCESSES: Record<CachedLanguage, Bodies> = {
  typescript: {
    handles: {
      earlyReturn: `if (!res.ok) { throw new Error("failed"); }
const data = await res.json();
if (res.status === 202) { return data.job; }
return data.title;`,
      earlyReturnOnCreated: `const res = await fetch("/created");
if (!res.ok) { throw new Error("failed"); }
const data = await res.json();
if (res.status === 201) { return data.receipt; }
return data.title;`,
      earlyReturnOnEmpty: `const res = await fetch("/empty");
if (!res.ok) { throw new Error("failed"); }
if (res.status === 204) { return null; }
return (await res.json()).title;`,
      onlyOk:
        "if (res.status === 200) { return (await res.json()).title; }\nreturn null;",
      onlyOkOrCreated: `const res = await fetch("/created");
if (res.status === 200) { return (await res.json()).title; }
return null;`,
      onlyOkOrEmpty: `const res = await fetch("/empty");
if (res.status === 200) { return (await res.json()).title; }
return null;`,
      onlyOkWithBodyReadFirst: `const data = await res.json();
if (res.status === 200) { return data.title; }
return null;`,
      onlyOkInElse:
        "if (res.status !== 200) { return null; } else { return (await res.json()).title; }",
      switchOnStatus: `const data = await res.json();
switch (res.status) {
  case 200:
    return data.title;
  case 202:
    return data.job;
  default:
    return null;
}`,
      axiosEarlyReturn: `const res = await axios.get("/item");
if (res.status === 202) { return res.data.job; }
return res.data.title;`,
      axiosElse: `const res = await axios.get("/item");
if (res.status === 202) {
  return res.data.job;
} else {
  return res.data.title;
}`,
      axiosTernary: `const res = await axios.get("/item");
return res.status === 202 ? res.data.job : res.data.title;`,
      axiosTernaryInTry: `try {
  const res = await axios.get("/item");
  return res.status === 202 ? res.data.job : res.data.title;
} catch (err: any) {
  if (err.response?.status === 404) { return null; }
  throw err;
}`,
    },
    reported: {
      earlyReturnSwapped: [
        `if (!res.ok) { throw new Error("failed"); }
const data = await res.json();
if (res.status === 202) { return data.title; }
return data.job;`,
        "misread",
      ],
      createdSwapped: [
        `const res = await fetch("/created");
if (!res.ok) { throw new Error("failed"); }
const data = await res.json();
if (res.status === 201) { return data.title; }
return data.receipt;`,
        "misread",
      ],
      noTestForSecondSuccess: [
        `if (!res.ok) { throw new Error("failed"); }
return (await res.json()).title;`,
        "misread",
      ],
      noTestForFailure: [
        `const data = await res.json();
if (res.status === 202) { return data.job; }
return data.title;`,
        "unhandled",
      ],
      noTestForFailureOnEmpty: [
        `const res = await fetch("/empty");
if (res.status === 204) { return null; }
return (await res.json()).title;`,
        "unhandled",
      ],
      returnsWholeBody: [
        "if (res.status === 202) { return null; }\nreturn res.json();",
        "unhandled",
      ],
      elseReadsTitle: [
        `if (res.status === 200) {
  return 1;
} else {
  return (await res.json()).title;
}`,
        "misread",
      ],
      elseOfSecondSuccessReadsTitle: [
        `const data = await res.json();
if (res.status === 202) {
  return data.job;
} else {
  return data.title;
}`,
        "misread",
      ],
      axiosCreatedSwapped: [
        `const res = await axios.get("/created");
if (res.status === 201) { return res.data.title; }
return res.data.receipt;`,
        "misread",
      ],
      axiosCreatedTernarySwapped: [
        `const res = await axios.get("/created");
return res.status === 201 ? res.data.title : res.data.receipt;`,
        "misread",
      ],
      switchSwapped: [
        `const data = await res.json();
switch (res.status) {
  case 200:
    return data.job;
  case 202:
    return data.title;
  default:
    return null;
}`,
        "misread",
      ],
      axiosEarlyReturnSwapped: [
        `const res = await axios.get("/item");
if (res.status === 202) { return res.data.title; }
return res.data.job;`,
        "misread",
      ],
      axiosElseSwapped: [
        `const res = await axios.get("/item");
if (res.status === 202) {
  return res.data.title;
} else {
  return res.data.job;
}`,
        "misread",
      ],
      axiosTernarySwapped: [
        `const res = await axios.get("/item");
return res.status === 202 ? res.data.title : res.data.job;`,
        "misread",
      ],
    },
  },
  python: {
    handles: {
      earlyReturn: `res.raise_for_status()
if res.status_code == 202:
    return res.json()["job"]
return res.json()["title"]`,
      earlyReturnOnCreated: `res = requests.get("http://api/created")
res.raise_for_status()
if res.status_code == 201:
    return res.json()["receipt"]
return res.json()["title"]`,
      earlyReturnOnEmpty: `res = requests.get("http://api/empty")
res.raise_for_status()
if res.status_code == 204:
    return None
return res.json()["title"]`,
      elseArm: `res.raise_for_status()
if res.status_code == 202:
    return res.json()["job"]
else:
    return res.json()["title"]`,
      ternary: `res.raise_for_status()
return res.json()["job"] if res.status_code == 202 else res.json()["title"]`,
      onlyOk:
        'if res.status_code == 200:\n    return res.json()["title"]\nreturn None',
      matchOnStatus: `match res.status_code:
    case 200:
        return res.json()["title"]
    case 202:
        return res.json()["job"]
    case _:
        return None`,
    },
    reported: {
      earlyReturnSwapped: [
        `res.raise_for_status()
if res.status_code == 202:
    return res.json()["title"]
return res.json()["job"]`,
        "misread",
      ],
      createdSwapped: [
        `res = requests.get("http://api/created")
res.raise_for_status()
if res.status_code == 201:
    return res.json()["title"]
return res.json()["receipt"]`,
        "misread",
      ],
      noTestForFailure: [
        `if res.status_code == 202:
    return res.json()["job"]
return res.json()["title"]`,
        "misread",
      ],
      noTestForFailureOnEmpty: [
        `res = requests.get("http://api/empty")
if res.status_code == 204:
    return None
return res.json()["title"]`,
        "misread",
      ],
      elseSwapped: [
        `res.raise_for_status()
if res.status_code == 202:
    return res.json()["title"]
else:
    return res.json()["job"]`,
        "misread",
      ],
      ternarySwapped: [
        `res.raise_for_status()
return res.json()["title"] if res.status_code == 202 else res.json()["job"]`,
        "misread",
      ],
      matchSwapped: [
        `match res.status_code:
    case 200:
        return res.json()["job"]
    case 202:
        return res.json()["title"]
    case _:
        return None`,
        "misread",
      ],
    },
  },
  ruby: {
    handles: {
      earlyReturn: `raise "failed" unless res.success?
return JSON.parse(res.body)["job"] if res.status == 202
JSON.parse(res.body)["title"]`,
      earlyReturnOnCreated: `res = Faraday.get("http://api/created")
raise "failed" unless res.success?
return JSON.parse(res.body)["receipt"] if res.status == 201
JSON.parse(res.body)["title"]`,
      earlyReturnOnEmpty: `res = Faraday.get("http://api/empty")
raise "failed" unless res.success?
return nil if res.status == 204
JSON.parse(res.body)["title"]`,
      elseArm: `raise "failed" unless res.success?
if res.status == 202
  JSON.parse(res.body)["job"]
else
  JSON.parse(res.body)["title"]
end`,
      ternary: `raise "failed" unless res.success?
res.status == 202 ? JSON.parse(res.body)["job"] : JSON.parse(res.body)["title"]`,
      onlyOk: 'return JSON.parse(res.body)["title"] if res.status == 200\nnil',
      caseOnStatus: `case res.status
when 200 then JSON.parse(res.body)["title"]
when 202 then JSON.parse(res.body)["job"]
end`,
    },
    reported: {
      earlyReturnSwapped: [
        `raise "failed" unless res.success?
return JSON.parse(res.body)["title"] if res.status == 202
JSON.parse(res.body)["job"]`,
        "misread",
      ],
      createdSwapped: [
        `res = Faraday.get("http://api/created")
raise "failed" unless res.success?
return JSON.parse(res.body)["title"] if res.status == 201
JSON.parse(res.body)["receipt"]`,
        "misread",
      ],
      noTestForFailure: [
        `return JSON.parse(res.body)["job"] if res.status == 202
JSON.parse(res.body)["title"]`,
        "misread",
      ],
      noTestForFailureOnEmpty: [
        `res = Faraday.get("http://api/empty")
return nil if res.status == 204
JSON.parse(res.body)["title"]`,
        "misread",
      ],
      elseSwapped: [
        `raise "failed" unless res.success?
if res.status == 202
  JSON.parse(res.body)["title"]
else
  JSON.parse(res.body)["job"]
end`,
        "misread",
      ],
      ternarySwapped: [
        `raise "failed" unless res.success?
res.status == 202 ? JSON.parse(res.body)["title"] : JSON.parse(res.body)["job"]`,
        "misread",
      ],
      caseSwapped: [
        `case res.status
when 200 then JSON.parse(res.body)["job"]
when 202 then JSON.parse(res.body)["title"]
end`,
        "misread",
      ],
    },
  },
};

const REPORTED_AS: Record<string, Reported> = {
  "high misreadProviderResponse": "misread",
  "high unhandledProviderCase": "unhandled",
  "low unhandledProviderCase": "maybeUnhandled",
};

let root: string;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-handled-failure-"));
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function clientNamed(
  name: string,
  body: string,
  { template, request }: Client,
): string {
  const makesRequest = /\/(item|created|empty)"/.test(body);
  const lines = makesRequest ? body : `${request}\n${body}`;
  return template.replace("NAME", name).replace("BODY", indented(lines, "  "));
}

/** What a check reports about each function, by its name. */
async function reportedFor(
  language: CachedLanguage,
  server: string,
  { handles, reported }: Bodies,
): Promise<Record<string, Reported[]>> {
  const client = CLIENTS[language];
  const { packs, file, header } = client;
  const bodies = [
    ...Object.entries(handles),
    ...Object.entries(reported).map(([name, [body]]) => [name, body] as const),
  ];
  const { pairs, findings } = checkAll([
    ...(await readSmallProject(root, {
      language: "python",
      packs: ["fastapi"],
      file: "server.py",
      source: server,
    })),
    ...(await readSmallProject(root, {
      language,
      packs,
      file,
      source: [
        header,
        ...bodies.map(([name, body]) => clientNamed(name, body, client)),
      ].join("\n"),
    })),
  ]);
  expect(pairs).toHaveLength(bodies.length);
  const found: Record<string, Reported[]> = {};
  for (const { kind, severity, confidence, consumer } of findings) {
    const as = REPORTED_AS[`${confidence?.level} ${kind}`];
    if (severity === "info") {
      continue;
    }
    const name = functionOf(consumer.summary);
    found[name] = [...new Set([...(found[name] ?? []), as ?? "otherwise"])];
  }
  return found;
}

const expectedFor = ({ reported }: Bodies): Record<string, Reported[]> =>
  Object.fromEntries(
    Object.entries(reported).map(([name, [, as]]) => [name, [as]]),
  );

describe("a client that keeps a field for a success", () => {
  it.each(SMALL_CLIENT_LANGUAGES)(
    "is reported in %s only when it can read the field off a failure",
    async (language) => {
      const bodies = CLIENTS[language];
      expect(await reportedFor(language, SERVER, bodies)).toEqual(
        expectedFor(bodies),
      );
    },
  );

  it.each(SMALL_CLIENT_LANGUAGES)(
    "is reported in %s only when it reads the wrong one of several successes, or no test keeps a failure out",
    async (language) => {
      const bodies = WITH_SEVERAL_SUCCESSES[language];
      expect(
        await reportedFor(language, SERVER_WITH_SEVERAL_SUCCESSES, bodies),
      ).toEqual(expectedFor(bodies));
    },
  );

  it("reads axios validateStatus on the call and in axios.create without falsely reporting caught 500s", async () => {
    const serverWith500 = `
from fastapi import FastAPI
from fastapi.responses import JSONResponse

app = FastAPI()


@app.get("/item")
def get_item(mode: str = "ok"):
    if mode == "missing":
        return JSONResponse(status_code=404, content={"error": "not_found"})
    if mode == "invalid":
        return JSONResponse(status_code=422, content={"error": "invalid"})
    if mode == "broken":
        return JSONResponse(status_code=500, content={"error": "server_error"})
    return JSONResponse(status_code=200, content={"title": "Widget"})
`;
    const clientSource = `
import axios from "axios";

const apiNull = axios.create({ validateStatus: null });
const apiTrue = axios.create({ validateStatus: () => true });
const apiLt500 = axios.create({ validateStatus: (s) => s < 500 });

export async function callNullUnguarded() {
  const res = await axios.get("/item", { validateStatus: null });
  return res.data.title;
}

export async function callTrueUnguarded() {
  const res = await axios.get("/item", { validateStatus: () => true });
  return res.data.title;
}

export async function callTrueGuarded() {
  const res = await axios.get("/item", { validateStatus: () => true });
  if (res.status !== 200) return null;
  return res.data.title;
}

export async function createNullUnguarded() {
  const res = await apiNull.get("/item");
  return res.data.title;
}

export async function createTrueUnguarded() {
  const res = await apiTrue.get("/item");
  return res.data.title;
}

export async function createTrueGuarded() {
  const res = await apiTrue.get("/item");
  if (res.status !== 200) return null;
  return res.data.title;
}

export async function callLt500Catches500() {
  try {
    const res = await axios.get("/item", { validateStatus: (s) => s < 500 });
    if (res.status === 404 || res.status === 422) return null;
    return res.data.title;
  } catch {
    return null;
  }
}

export async function createLt500Catches500() {
  try {
    const res = await apiLt500.get("/item");
    if (res.status === 404 || res.status === 422) return null;
    return res.data.title;
  } catch {
    return null;
  }
}

export async function callLt500MissingFieldOn200() {
  const res = await axios.get("/item", { validateStatus: (s) => s < 500 });
  return res.data.nonexistent;
}
`;
    const { pairs, findings } = checkAll([
      ...(await readSmallProject(root, {
        language: "python",
        packs: ["fastapi"],
        file: "server.py",
        source: serverWith500,
      })),
      ...(await readSmallProject(root, {
        language: "typescript",
        packs: ["axios"],
        file: "client.ts",
        source: clientSource,
      })),
    ]);
    expect(pairs).toHaveLength(9);

    const found: Record<string, Reported[]> = {};
    for (const { kind, severity, confidence, consumer } of findings) {
      if (severity === "info") {
        continue;
      }
      const as = REPORTED_AS[`${confidence?.level} ${kind}`];
      const name = functionOf(consumer.summary);
      found[name] = [...new Set([...(found[name] ?? []), as ?? "otherwise"])];
    }

    expect(found).toEqual({
      callNullUnguarded: ["unhandled"],
      callTrueUnguarded: ["unhandled"],
      createNullUnguarded: ["unhandled"],
      createTrueUnguarded: ["unhandled"],
      callLt500MissingFieldOn200: ["misread"],
    });
  });
});
