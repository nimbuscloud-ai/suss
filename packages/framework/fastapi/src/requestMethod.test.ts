import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { extractPythonProject, findPythonFiles } from "@suss/adapter-python";
import { readHttpMetadata, servingMethods } from "@suss/behavioral-ir";

import { fastapiFramework } from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** The routes of a function served at GET, POST and DELETE. */
async function routesOf(
  parameter: string,
  body: string,
): Promise<BehavioralSummary[]> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fastapi-method-"));
  tempDirs.push(dir);
  fs.writeFileSync(
    path.join(dir, "main.py"),
    `from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from starlette.requests import Request as StarletteRequest

app = FastAPI()


@app.api_route("/items", methods=["GET", "POST", "DELETE"])
async def items(${parameter}):
${body}
`,
  );
  const { summaries } = await extractPythonProject({
    files: findPythonFiles(dir),
    roots: [dir],
    packs: [fastapiFramework()],
    workspaceRoot: dir,
  });
  return summaries.filter((one) => one.identity.name === "items");
}

function statusesOf(summary: BehavioralSummary): unknown[] {
  return summary.transitions.flatMap(({ output }) =>
    output.type === "response" && output.statusCode?.type === "literal"
      ? [output.statusCode.value]
      : [],
  );
}

/** The statuses each route sends for its own method, by method. */
async function statusesByMethod(
  parameter: string,
  body: string,
): Promise<Record<string, unknown[]>> {
  const routes = await routesOf(parameter, body);
  return Object.fromEntries(
    routes.flatMap((route) => {
      const semantics = route.identity.boundaryBinding?.semantics;
      return semantics?.name === "rest" && semantics.method !== null
        ? [
            [
              semantics.method,
              statusesOf(servingMethods(route, [semantics.method])),
            ],
          ]
        : [];
    }),
  );
}

const byMethod = (request: string): string => `
    if ${request}.method == "POST":
        return JSONResponse({"id": 1}, status_code=201)
    if ${request}.method == "GET":
        return JSONResponse([], status_code=200)
    return JSONResponse({}, status_code=405)`;

const SPLIT = { GET: [200], POST: [201], DELETE: [405] };

describe("a route that tests the request's method", () => {
  it.each([
    ["request: Request", "request"],
    ["req: Request", "req"],
    ["req: StarletteRequest", "req"],
  ])(
    "sends one status per method when it takes %s",
    async (parameter, name) => {
      expect(await statusesByMethod(parameter, byMethod(name))).toEqual(SPLIT);
    },
  );

  it("decides a match on the method", async () => {
    expect(
      await statusesByMethod(
        "request: Request",
        `
    match request.method:
        case "POST":
            return JSONResponse({"id": 1}, status_code=201)
        case "GET" | "HEAD":
            return JSONResponse([], status_code=200)
        case _:
            return JSONResponse({}, status_code=405)`,
      ),
    ).toEqual(SPLIT);
  });

  it("decides a method compared with a list of them", async () => {
    expect(
      await statusesByMethod(
        "request: Request",
        `
    if request.method in ("POST", "PUT"):
        return JSONResponse({"id": 1}, status_code=201)
    if request.method not in ("GET", "HEAD"):
        return JSONResponse({}, status_code=405)
    return JSONResponse([], status_code=200)`,
      ),
    ).toEqual(SPLIT);
  });

  it("keeps every status of a test on another value's method", async () => {
    const statuses = await statusesByMethod("job: str", byMethod("job"));
    expect(statuses.GET).toEqual(expect.arrayContaining([201, 200, 405]));
  });

  it("doesn't say that the route for GET also serves HEAD, which gets a 405", async () => {
    const routes = await routesOf("request: Request", byMethod("request"));
    const others = routes.map((route) => {
      const { alsoServes, answeredFor } = readHttpMetadata(route) ?? {};
      return { alsoServes, answeredFor };
    });
    expect(others).toEqual([{}, {}, {}]);
  });

  it("gives the parameter the role of the request", async () => {
    const [route] = await routesOf("req: Request", byMethod("req"));
    expect(route?.inputs).toEqual([
      expect.objectContaining({ name: "req", role: "request" }),
    ]);
  });
});
