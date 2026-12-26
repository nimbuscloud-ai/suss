/**
 * pythonPrograms.ts: the small Python projects that random edits are made
 * to.
 *
 * Each has functions, classes and constants that nothing uses at first,
 * since the first use of something is the edit a cached run missed before.
 */

import { requestsClient } from "@suss/client-requests";
import { fastapiFramework } from "@suss/framework-fastapi";

import { PYTHON_EDITS } from "./indentedParts.js";
import { pythonReads } from "./projectReads.js";

import type { EditProgram } from "./editPrograms.js";
import type { Files } from "./statementEdits.js";

const REQUIREMENTS = "fastapi\nrequests\n";

const PASSED_VALUES: Files = {
  "requirements.txt": REQUIREMENTS,
  "app/__init__.py": "",
  "app/loads.py": `import requests

BASE = "https://api.test"
UNUSED = "/unused"


def load(key="id", base=BASE):
    return requests.get(base + "/" + key)


def send(method, path, base=BASE):
    return requests.request(method, base + path)


def unused(key):
    return load(key)
`,
  "app/names.py": `ORDER = "order"
CART = "cart"
METHOD = "PATCH"
SPARE = "spare"
`,
  "app/calls.py": `from app import loads
from app.loads import load, send
from app.names import METHOD, ORDER


def by_name():
    return load(ORDER)


def change(path):
    if path == "":
        raise ValueError("no path")
    return send(METHOD, path)


def through(run):
    return run("late")


def spare():
    return through(loads.load)
`,
  "app/main.py": `from fastapi import FastAPI, HTTPException

from app.calls import by_name, change

app = FastAPI()


@app.get("/orders")
def orders():
    found = by_name()
    if found.status_code == 404:
        raise HTTPException(status_code=404)
    return found.json()


@app.patch("/orders/{order_id}")
def patch_order(order_id: str):
    change("/orders")
    return {"id": order_id}
`,
};

const CLASSES: Files = {
  "requirements.txt": REQUIREMENTS,
  "shop/__init__.py": "",
  "shop/depot.py": `import requests


class Depot:
    prefix = "/depot"

    def __init__(self, base):
        self.base = base

    def path(self):
        return self.prefix

    def load(self, key):
        return requests.get(self.base + self.path())

    def step(self, key):
        if key == "":
            raise ValueError("no key")
        return self.load(key)
`,
  "shop/couriers.py": `from shop.depot import Depot


class Couriers(Depot):
    prefix = "/couriers"


class Bikes(Couriers):
    def path(self):
        return "/bikes"

    @classmethod
    def made(cls):
        return cls("https://bikes.test")


class Spare(Depot):
    prefix = "/spare"
`,
  "shop/service.py": `from shop.couriers import Bikes, Couriers


class Service:
    def __init__(self, depot, other=None):
        self.depot = depot
        self.other = other

    def go(self, key):
        return self.depot.step(key)

    def spare(self, key):
        return self.other.load(key)


service = Service(Couriers("https://couriers.test"), Bikes.made())
`,
  "shop/main.py": `from fastapi import APIRouter, Depends, FastAPI

from shop.service import service

app = FastAPI()
router = APIRouter(prefix="/shop")


def current_user(token: str = ""):
    return token


@router.get("/items/{key}")
def item(key: str, user=Depends(current_user)):
    return service.go(key)


@router.delete("/items/{key}", status_code=204)
def remove(key: str):
    service.depot.load(key)


app.include_router(router)
`,
};

const MODULES: Files = {
  "requirements.txt": REQUIREMENTS,
  "api/__init__.py": `from api.find import find as first
from api.other import *
`,
  "api/find.py": `import requests


def find(key):
    if key == "":
        raise ValueError("no key")
    return requests.get("https://find.test/" + key)


def slow(key):
    return requests.get("https://slow.test/" + key)
`,
  "api/other.py": `import requests


def other(key):
    return requests.post("https://other.test/" + key)


def spare():
    return other("spare")
`,
  "api/table.py": `import api.find as finder
from api.other import other

HANDLERS = {"find": finder.find, "other": other}


def register(name, handler):
    HANDLERS[name] = handler


def run(name, key):
    return HANDLERS[name](key)
`,
  "api/main.py": `import api
from api import table
from api.find import slow
from fastapi import FastAPI

app = FastAPI()
table.register("slow", slow)


@app.get("/first")
def first():
    return api.first("a")


@app.get("/run/{name}")
def run(name: str):
    return table.run(name, "b")


@app.get("/other")
def other():
    return api.other("c")
`,
};

export const PYTHON_PROGRAMS: readonly EditProgram[] = [
  { name: "python passed values", files: PASSED_VALUES },
  { name: "python classes", files: CLASSES },
  { name: "python modules", files: MODULES },
].map((program) => ({
  ...program,
  language: PYTHON_EDITS,
  open: pythonReads(() => [fastapiFramework(), requestsClient()]),
}));
