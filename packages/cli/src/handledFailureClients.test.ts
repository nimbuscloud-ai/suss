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

/** The first two are at high confidence. A `catch` that may handle anything makes the third one low. */
type Reported = "misread" | "unhandled" | "maybeUnhandled" | "otherwise";

interface Client {
  packs: string[];
  file: string;
  header: string;
  /** One client, with NAME and BODY where those go. */
  template: string;
  /** Puts the response in `res`, for a body that doesn't make the request itself. */
  request: string;
  handles: Record<string, string>;
  reported: Record<string, readonly [body: string, as: Reported]>;
}

const CLIENTS: Record<CachedLanguage, Client> = {
  typescript: {
    packs: ["fetch", "axios"],
    file: "client.ts",
    header:
      'import axios from "axios";\ndeclare function show(value: unknown): void;',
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
  const lines = body.includes("/item") ? body : `${request}\n${body}`;
  return template.replace("NAME", name).replace("BODY", indented(lines, "  "));
}

/** What a check reports about each function, by its name. */
async function reportedFor(
  language: CachedLanguage,
): Promise<Record<string, Reported[]>> {
  const client = CLIENTS[language];
  const { packs, file, header, handles, reported } = client;
  const bodies = [
    ...Object.entries(handles),
    ...Object.entries(reported).map(([name, [body]]) => [name, body] as const),
  ];
  const { pairs, findings } = checkAll([
    ...(await readSmallProject(root, {
      language: "python",
      packs: ["fastapi"],
      file: "server.py",
      source: SERVER,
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

describe("a client that keeps a field for a success", () => {
  it.each(SMALL_CLIENT_LANGUAGES)(
    "is reported in %s only when it can read the field off a failure",
    async (language) => {
      const { reported } = CLIENTS[language];
      expect(await reportedFor(language)).toEqual(
        Object.fromEntries(
          Object.entries(reported).map(([name, [, as]]) => [name, [as]]),
        ),
      );
    },
  );
});
