/**
 * Which response a route sends for an error it raises, with the app's
 * error handlers beside the ones FastAPI registers itself. FastAPI
 * 0.168.4 on Starlette 1.11.2 sent each status in the table for the
 * same app.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { extractPythonProject, findPythonFiles } from "@suss/adapter-python";
import { readHttpMetadata, readWrapperMetadata } from "@suss/behavioral-ir";

import { fastapiFramework } from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function extracted(
  files: Record<string, string>,
): Promise<BehavioralSummary[]> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-fastapi-handlers-"));
  dirs.push(dir);
  for (const [name, source] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), source);
  }
  const { summaries } = await extractPythonProject({
    files: findPythonFiles(dir),
    packs: [fastapiFramework()],
    roots: [dir],
    workspaceRoot: dir,
  });
  return summaries;
}

/** The statuses a route may end a request with besides its own 200, each marked when suss isn't certain of it. */
function sentBy(
  summaries: readonly BehavioralSummary[],
  route: string,
): string[] {
  const found = summaries.find((one) => one.identity.name === route);
  expect(found, `no route ${route}`).toBeDefined();
  return (found?.transitions ?? []).flatMap((transition) => {
    const { output, confidence } = transition;
    if (
      output.type !== "response" ||
      output.statusCode?.type !== "literal" ||
      output.statusCode.value === 200
    ) {
      return [];
    }
    const unsure =
      confidence?.level === "low" ||
      readWrapperMetadata(transition)?.catchUncertain === true;
    return [`${output.statusCode.value}${unsure ? " maybe" : ""}`];
  });
}

const ROUTES = `
from fastapi import FastAPI, HTTPException, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException


class OrderMissing(HTTPException):
    def __init__(self):
        super().__init__(status_code=404)


ERRORS = {"no_id": HTTPException(status_code=400)}
app = FastAPI()


@app.get("/http400")
def http400():
    raise HTTPException(status_code=400)


@app.get("/starlette403")
def starlette403():
    raise StarletteHTTPException(status_code=403)


@app.get("/own404")
def own404():
    raise OrderMissing()


@app.get("/value")
def value():
    raise ValueError("x")


@app.get("/unicode")
def unicode():
    raise UnicodeError("x")


@app.get("/broken")
def broken():
    raise RuntimeError("x")


@app.get("/held")
def held(kind: str):
    raise ERRORS[kind]


@app.get("/typed/{key}")
def typed(key: int):
    return {"key": key}

`;

/** One error handler that sends this status, registered for these classes. */
const handler = (status: number, ...listed: string[]): string =>
  [
    "",
    ...listed.map((one) => `@app.exception_handler(${one})`),
    `async def handler_${status}(request: Request, error):`,
    `    return JSONResponse({"error": "x"}, status_code=${status})`,
    "",
  ].join("\n");

interface Case {
  name: string;
  handlers: string;
  sent: Record<string, string[]>;
}

const OWN = {
  http400: ["400"],
  starlette403: ["403"],
  own404: ["404"],
  value: [],
  unicode: [],
  broken: [],
  typed: ["422"],
};

const CASES: Case[] = [
  { name: "no handler", handlers: "", sent: OWN },
  {
    name: "a handler for Exception, which gets no HTTP exception and no validation failure",
    handlers: handler(511, "Exception"),
    sent: { ...OWN, value: ["511"], unicode: ["511"], broken: ["511"] },
  },
  {
    name: "a handler for Starlette's HTTPException, which takes the place of FastAPI's own",
    handlers: handler(513, "StarletteHTTPException"),
    sent: { ...OWN, http400: ["513"], starlette403: ["513"], own404: ["513"] },
  },
  {
    name: "a handler for FastAPI's HTTPException, which doesn't get Starlette's",
    handlers: handler(514, "HTTPException"),
    sent: { ...OWN, http400: ["514"], own404: ["514"] },
  },
  {
    name: "a handler for the project's own subclass beside one for Exception",
    handlers: handler(515, "OrderMissing") + handler(511, "Exception"),
    sent: {
      ...OWN,
      own404: ["515"],
      value: ["511"],
      unicode: ["511"],
      broken: ["511"],
    },
  },
  {
    name: "a handler for ValueError beside one for Exception",
    handlers: handler(517, "ValueError") + handler(511, "Exception"),
    sent: { ...OWN, value: ["517"], unicode: ["517"], broken: ["511"] },
  },
  {
    name: "a handler for a request that doesn't validate",
    handlers: handler(518, "RequestValidationError"),
    sent: { ...OWN, typed: ["518"] },
  },
  {
    name: "a handler for a status, which goes before one for the error's class",
    handlers:
      handler(520, "404", "status.HTTP_403_FORBIDDEN") +
      handler(513, "StarletteHTTPException") +
      handler(515, "OrderMissing"),
    sent: { ...OWN, http400: ["513"], starlette403: ["520"], own404: ["520"] },
  },
  {
    name: "a handler for 422, which doesn't get a request that doesn't validate",
    handlers: handler(521, "422"),
    sent: OWN,
  },
  {
    name: "a handler for 500, which is one for Exception, and the later of the two gets the error",
    handlers: handler(511, "Exception") + handler(512, "500"),
    sent: { ...OWN, value: ["512"], unicode: ["512"], broken: ["512"] },
  },
  {
    name: "one function registered for two classes",
    handlers: handler(519, "OrderMissing", "ValueError"),
    sent: { ...OWN, own404: ["519"], value: ["519"], unicode: ["519"] },
  },
];

describe("what a FastAPI route sends for an error it raises", () => {
  it.each(CASES)("with $name", async ({ handlers, sent }) => {
    const summaries = await extracted({ "main.py": ROUTES + handlers });
    const said = Object.fromEntries(
      Object.keys(sent).map((route) => [route, sentBy(summaries, route)]),
    );
    expect(said).toEqual(sent);
  });

  it("says which part of the request an error handler's status is for, when nothing else reaches it", async () => {
    const summaries = await extracted({
      "main.py": `${ROUTES}
@app.get("/both/{key}")
def both(key: int):
    raise ValueError("x")

${handler(518, "RequestValidationError", "ValueError")}`,
    });
    const inputs = (name: string) =>
      summaries
        .find((one) => one.identity.name === name)
        ?.transitions.filter(
          ({ output }) =>
            output.type === "response" &&
            output.statusCode?.type === "literal" &&
            output.statusCode.value === 518,
        )
        .map((one) => readHttpMetadata(one)?.refusedInput);

    expect(inputs("typed")).toEqual(["pathParams"]);
    expect(inputs("value")).toEqual([undefined]);
    expect(inputs("both")).toEqual([undefined]);
  });

  it("leaves a gap for an error whose class suss can't tell, and gives none of the handlers' statuses", async () => {
    const summaries = await extracted({
      "main.py":
        ROUTES + handler(517, "ValueError") + handler(511, "Exception"),
    });
    const held = summaries.find((one) => one.identity.name === "held");
    expect(sentBy(summaries, "held")).toEqual(["422"]);
    expect(held?.gaps).toEqual([
      {
        type: "unreadOutcome",
        conditions: [],
        consequence: "unknown",
        description:
          "suss couldn't tell which error is raised on line 49, so it doesn't know what status this route sends for it",
      },
    ]);
  });

  it("may hand an error whose status suss couldn't read to a handler for a status", async () => {
    const summaries = await extracted({
      "main.py": `${ROUTES}
@app.get("/sent/{code}")
def sent(code: str):
    raise HTTPException(status_code=int(code))

${handler(520, "404")}`,
    });
    expect(sentBy(summaries, "sent")).toEqual(["520 maybe"]);
  });

  it("hands an error of a library no pack lists to the handler for its class", async () => {
    const summaries = await extracted({
      "main.py": `
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from slowapi.errors import RateLimitExceeded
from sqlalchemy.exc import IntegrityError

app = FastAPI()


@app.get("/orders")
def orders():
    raise IntegrityError("x", {}, None)

${handler(429, "RateLimitExceeded")}
${handler(409, "IntegrityError")}
`,
    });
    expect(sentBy(summaries, "orders")).toEqual(["409"]);
  });
});

describe("what a FastAPI route sends for an error raised before it runs", () => {
  const APP = `
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse

app = FastAPI()


def refuse(request):
    if "authorization" not in request.headers:
        raise HTTPException(status_code=401)

`;
  const middleware = (raises: string): string => `
@app.middleware("http")
async def guard(request: Request, call_next):
    if "authorization" not in request.headers:
        ${raises}
    return await call_next(request)


@app.get("/things")
def things():
    return []

`;
  const dependency = (raises: string): string => `
def login(request: Request):
    if "authorization" not in request.headers:
        ${raises}


@app.get("/things", dependencies=[Depends(login)])
def things():
    return []

`;
  const refusals = ["raise HTTPException(status_code=401)", "refuse(request)"];

  it.each(refusals)("in middleware, by %s", async (raises) => {
    const cases: Record<string, string[]> = {
      "": [],
      [handler(513, "HTTPException")]: [],
      [handler(520, "401")]: [],
      [handler(511, "Exception")]: ["511"],
      [handler(512, "500")]: ["512"],
      [handler(513, "HTTPException") + handler(511, "Exception")]: ["511"],
    };
    for (const [handlers, sent] of Object.entries(cases)) {
      const summaries = await extracted({
        "main.py": APP + middleware(raises) + handlers,
      });
      expect(sentBy(summaries, "things"), handlers).toEqual(sent);
    }
  });

  it.each(refusals)("in a dependency, by %s", async (raises) => {
    const cases: Record<string, string[]> = {
      "": ["401"],
      [handler(511, "Exception")]: ["401"],
      [handler(513, "HTTPException")]: ["513"],
      [handler(520, "401")]: ["520"],
    };
    for (const [handlers, sent] of Object.entries(cases)) {
      const summaries = await extracted({
        "main.py": APP + dependency(raises) + handlers,
      });
      expect(sentBy(summaries, "things"), handlers).toEqual(sent);
    }
  });
});

describe("the error handlers of a run with two FastAPI apps", () => {
  const app = (name: string, status: number): string => `
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from shared import router

app = FastAPI()
app.include_router(router)


@app.get("/${name}")
def ${name}():
    raise ValueError("x")

${handler(status, "ValueError")}
`;

  it("run for the routes of the app they're registered on, and may run for one both apps serve", async () => {
    const summaries = await extracted({
      "shared.py": `
from fastapi import APIRouter

router = APIRouter(prefix="/shared")


@router.get("/value")
def shared():
    raise ValueError("x")
`,
      "orders.py": app("orders", 411),
      "stock.py": app("stock", 412),
    });
    expect(sentBy(summaries, "orders")).toEqual(["411"]);
    expect(sentBy(summaries, "stock")).toEqual(["412"]);
    expect(sentBy(summaries, "shared").sort()).toEqual([
      "411 maybe",
      "412 maybe",
    ]);
    const applied = summaries
      .filter((one) => one.identity.name === "shared")
      .flatMap((one) => readWrapperMetadata(one)?.applied ?? []);
    expect(applied.map((one) => one.mayNotRun)).toEqual(
      ["stock.py:6", "orders.py:6"].map(
        (place) =>
          `this route is also served without this error handler, which is registered on the \`FastAPI\` at ${place}`,
      ),
    );
  });
});
