/**
 * When a FastAPI route can send its own 422. Each kind of input was tried on
 * FastAPI 0.115, apart from forms, uploads and `EmailStr`.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { extractPythonProject, findPythonFiles } from "@suss/adapter-python";

import { fastapiFramework } from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const HEADER = [
  "import datetime, enum, inspect, uuid",
  "import pathlib",
  "import typing",
  "from typing import Annotated, Any, List, Literal, NewType, Optional, Union",
  "import fastapi",
  "from fastapi import APIRouter, Body, Cookie, Depends, Depends as D, FastAPI, File, Form, Header, Path, Query, Request, Response, UploadFile",
  "from fastapi.security import OAuth2PasswordBearer, OAuth2PasswordRequestForm",
  "from pydantic import AfterValidator, BaseModel, EmailStr, StringConstraints, conlist, constr",
  "from uuid import UUID",
  "from outside import OutsideCallable, OutsideType, outside_dependency",
  "from shared import CurrentPage, Depends as SharedDepends, ShortName, get_tenant",
  "",
  "app = FastAPI()",
  'oauth2_scheme = OAuth2PasswordBearer(tokenUrl="token")',
  "",
  "class Color(str, enum.Enum):",
  '    red = "red"',
  "",
  "class Item(BaseModel):",
  "    name: Optional[str] = None",
  "",
  "class Paging(BaseModel):",
  "    limit: int = 10",
  "",
  "class Limits:",
  "    def __init__(self, limit: int = 10):",
  "        self.limit = limit",
  "",
  "class Nothing:",
  "    def __init__(self, sort: str = 'name'):",
  "        self.sort = sort",
  "",
  "class RoleChecker:",
  "    def __init__(self, role):",
  "        self.role = role",
  "    def __call__(self, limit: int = 1):",
  "        return limit",
  "",
  "is_admin = RoleChecker('admin')",
  'UserId = NewType("UserId", str)',
  "Name = Annotated[str, StringConstraints(max_length=3)]",
  "",
  "def get_db():",
  "    yield None",
  "",
  "def search(q: Optional[str] = None):",
  "    return q",
  "",
  "def required_search(q: str):",
  "    return q",
  "",
  "def nested(q=Depends(required_search)):",
  "    return q",
  "",
  "def order_number(order_id: int):",
  "    return order_id",
  "",
  "def dependable(model):",
  "    def build(**fields):",
  "        return model(**fields)",
  "    build.__signature__ = inspect.signature(model)",
  "    return build",
  "",
];

const SHARED = [
  "from typing import Annotated",
  "from fastapi import Depends, Query",
  "",
  "def page(number: int = 1):",
  "    return number",
  "",
  "def get_tenant(x: str = Query(None)):",
  "    return x",
  "",
  "CurrentPage = Annotated[int, Depends(page)]",
  "ShortName = Annotated[str, Query(max_length=3)]",
  "",
];

async function routeWith(
  signature: string,
  { at = "/orders", decorator = "" } = {},
): Promise<BehavioralSummary> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fastapi-422-"));
  tempDirs.push(dir);
  fs.writeFileSync(path.join(dir, "shared.py"), SHARED.join("\n"));
  fs.writeFileSync(
    path.join(dir, "main.py"),
    [
      ...HEADER,
      `@app.get("${at}"${decorator})`,
      `def orders(${signature}):`,
      "    return {}",
      "",
    ].join("\n"),
  );
  const { summaries } = await extractPythonProject({
    files: findPythonFiles(dir),
    roots: [dir],
    packs: [fastapiFramework()],
    workspaceRoot: dir,
  });
  const route = summaries.find((summary) => summary.identity.name === "orders");
  if (route === undefined) {
    throw new Error("the route has no summary");
  }
  return route;
}

/** The confidence of the route's 422, or null when it has none. */
function refusal(route: BehavioralSummary) {
  const found = route.transitions.find(
    ({ output }) =>
      output.type === "response" &&
      output.statusCode?.type === "literal" &&
      output.statusCode.value === 422,
  );
  if (found === undefined) {
    return null;
  }
  return found.confidence?.level === "low"
    ? (found.confidence.reason ?? "low")
    : "certain";
}

describe("a path parameter", () => {
  it.each([
    ["id: str", "/x/{id}"],
    ["id", "/x/{id}"],
    ["id: Any", "/x/{id}"],
    ["id: typing.Any", "/x/{id}"],
    ["id: UserId", "/x/{id}"],
    ["id: pathlib.Path", "/x/{id:path}"],
    ['id: str = Path(title="The id")', "/x/{id}"],
    ["id: Annotated[str, Path()]", "/x/{id}"],
    ["id: int", "/x/{id:int}"],
    ["id: UUID", "/x/{id:uuid}"],
    ["request: Request, response: Response", "/x/{id}"],
  ])(
    "that takes any text the path matches has no 422: %s at %s",
    async (signature, at) => {
      expect(refusal(await routeWith(signature, { at }))).toBeNull();
    },
  );

  it.each([
    ["id: int", "/x/{id}"],
    ["id: UUID", "/x/{id}"],
    ["id: uuid.UUID", "/x/{id}"],
    ["id: Color", "/x/{id}"],
    ["id: EmailStr", "/x/{id}"],
    ["id: str = Path(min_length=3)", "/x/{id}"],
    ['id: Annotated[str, Path(pattern="^a")]', "/x/{id}"],
    ["id: Name", "/x/{id}"],
    ["id: str", "/x/{id:int}"],
  ])(
    "with a type or a constraint can be refused: %s at %s",
    async (signature, at) => {
      expect(refusal(await routeWith(signature, { at }))).toBe("certain");
    },
  );
});

describe("a query parameter, a header or a cookie", () => {
  it.each([
    "q: Optional[str] = None",
    "q: str | None = None",
    'q: str = "all"',
    "q=5",
    "q: Union[int, str] = 1",
    "q: List[str] = Query([])",
    "q: str = Query(None)",
    'q: str = Query(default="a", title="Search")',
    "q: str = Query(None, max_length=None)",
    "q: str = Query('a', strict=True)",
    "q: List[str] = Query([], max_items=None)",
    "q: Annotated[str, Query(default_factory=list)]",
    "x_tenant: Optional[str] = Header(None)",
    "x_tenant: Annotated[Optional[str], Header()] = None",
    "session: Optional[str] = Cookie(None)",
  ])(
    "that may be left out and takes any text has no 422: %s",
    async (signature) => {
      expect(refusal(await routeWith(signature))).toBeNull();
    },
  );

  it.each([
    "q: str",
    "q",
    "q: Optional[str]",
    "q: str = Query()",
    "q: str = Query(...)",
    "q: str = ...",
    "x_tenant: str = Header()",
    "q: int = 5",
    "q: bool = False",
    "q: Optional[datetime.datetime] = None",
    "q: Literal['a'] = 'a'",
    "q: Color = Color.red",
    "q: List[int] = Query([])",
    "q: str = Query(None, max_length=3)",
    "q: constr(max_length=3) = 'a'",
    "q: List[str] = Query(..., max_items=3)",
    "q: List[int] = Query([], max_items=3)",
    "q: int = Query(1, strict=True)",
    "q: Optional[Annotated[str, Query(max_length=3)]] = None",
    "q: ShortName = 'a'",
    "paging: Annotated[Paging, Query()]",
  ])(
    "that is required, typed or constrained can be refused: %s",
    async (signature) => {
      expect(refusal(await routeWith(signature))).toBe("certain");
    },
  );

  it.each([
    ["q: OutsideType = None", "The input `q` has a type suss couldn't read"],
    [
      "q: Annotated[str, AfterValidator(check)] = 'a'",
      "The input `q` is checked by `AfterValidator`, and suss doesn't know what that refuses",
    ],
    [
      "q: str = Query(None, **limits)",
      "The input `q` is declared with keywords suss couldn't read",
    ],
    [
      "q: List[str] = Query([], max_items=3)",
      "The input `q` sets `max_items`. FastAPI enforces it with Pydantic 1, and with Pydantic 2 only copies it into the OpenAPI document. suss doesn't know which version runs",
    ],
    [
      "q: Annotated[List[str], Query(min_items=2)] = []",
      "The input `q` sets `min_items`. FastAPI enforces it with Pydantic 1, and with Pydantic 2 only copies it into the OpenAPI document. suss doesn't know which version runs",
    ],
    [
      "q: conlist(str, min_items=2) = Query([])",
      "The input `q` is checked by `conlist`, and suss doesn't know what that refuses",
    ],
    [
      "item: Annotated[Item, Query()]",
      "The input `item` is a model whose fields may have checks suss didn't read",
    ],
  ])(
    "suss can't settle has a 422 at low confidence, with the reason: %s",
    async (signature, why) => {
      expect(refusal(await routeWith(signature))).toBe(why);
    },
  );
});

describe("a body", () => {
  it.each([
    "item: Item",
    "item: Item = None",
    "item: dict = None",
    "name: Any = Body(None)",
    "name: str = Form(None)",
    "upload: UploadFile = File(None)",
    "upload: UploadFile = None",
  ])("can be refused, whatever its type and default: %s", async (signature) => {
    expect(refusal(await routeWith(signature))).toBe("certain");
  });
});

describe("a dependency", () => {
  it.each([
    "db=Depends(get_db)",
    "db=D(get_db)",
    "db=SharedDepends(get_db)",
    "db=fastapi.Depends(get_db)",
    "q=Depends(search)",
    "sort: Nothing = Depends()",
    "sort: Annotated[Nothing, Depends()]",
    "tenant=Depends(get_tenant)",
  ])(
    "whose inputs take any text adds no 422 and no gap: %s",
    async (signature) => {
      const route = await routeWith(signature);

      expect(refusal(route)).toBeNull();
      expect(route.gaps).toEqual([]);
    },
  );

  it("whose security instance takes no validated input adds no 422 and notes the unread dependency", async () => {
    const route = await routeWith("token: str = Depends(oauth2_scheme)");

    expect(refusal(route)).toBeNull();
    expect(route.gaps.map((gap) => gap.description)).toEqual([
      "The dependency oauth2_scheme runs before this route's handler and may respond first. suss didn't read it, so any response it sends is missing from this summary",
    ]);
  });

  it.each([
    ["q=Depends(required_search)", "/orders"],
    ["q=Depends(dependency=required_search)", "/orders"],
    ["q=Depends(nested)", "/orders"],
    ["limits: Limits = Depends(Limits)", "/orders"],
    ["limits: Limits = Depends()", "/orders"],
    ["paging: Paging = Depends()", "/orders"],
    ["paging: Paging = Depends(Paging)", "/orders"],
    ["page: CurrentPage", "/orders"],
    ["form: OAuth2PasswordRequestForm = Depends()", "/orders"],
    ["form: Annotated[OAuth2PasswordRequestForm, Depends()]", "/orders"],
    ["order=Depends(order_number)", "/orders/{order_id}"],
    ["x=Depends(is_admin)", "/orders"],
    ['x=Depends(RoleChecker("a"))', "/orders"],
    ['x=fastapi.Depends(RoleChecker("a"))', "/orders"],
  ])(
    "with an input that can be refused adds the 422: %s",
    async (signature, at) => {
      expect(refusal(await routeWith(signature, { at }))).toBe("certain");
    },
  );

  it("that is a model with untyped, optional fields has a 422 at low confidence", async () => {
    expect(refusal(await routeWith("item: Item = Depends()"))).toBe(
      "The input `Item` is a model whose fields may have checks suss didn't read",
    );
  });

  it("listed on the decorator is read the same way", async () => {
    const listed = (name: string) =>
      routeWith("", { decorator: `, dependencies=[Depends(${name})]` });

    expect(refusal(await listed("search"))).toBeNull();
    expect(refusal(await listed("required_search"))).toBe("certain");
  });

  it.each([
    ["x=Depends(outside_dependency)", "outside_dependency"],
    ["x=D(outside_dependency)", "outside_dependency"],
    ["x=SharedDepends(outside_dependency)", "outside_dependency"],
    ['x=Depends(OutsideCallable("a"))', 'OutsideCallable("a")'],
    ["x: Paging = Depends(dependable(Paging))", "dependable(Paging)"],
  ])(
    "suss can't read has a 422 at low confidence, with the reason: %s",
    async (signature, name) => {
      expect(refusal(await routeWith(signature))).toBe(
        `suss couldn't read which inputs the dependency \`${name}\` takes from the request`,
      );
    },
  );
});
