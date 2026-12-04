// A route's models are read through many files. After an edit to one, a
// cached run has to write what a cold run writes. `./version.js` is mocked
// so that a run from source caches.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./version.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./version.js")>();
  return {
    ...actual,
    adapterStamp: {
      ...actual.adapterStamp,
      declineWhenRunFromSource: (cacheDir: string | null) => cacheDir,
    },
  };
});

import { TEST_ROUTE_MODELS } from "./__fixtures__/modelLibrary.js";
import { modelRoutePack } from "./__fixtures__/modelRoutes.js";
import { extractPythonProject, findPythonFiles } from "./project.js";

import type { CacheDiagnostic } from "@suss/extractor";

const APP: Record<string, string> = {
  "naming.py": "from pydantic.alias_generators import to_camel as key_for\n",
  "settings.py": `from pydantic import ConfigDict

SHARED = ConfigDict(populate_by_name=True)
EXCLUDED = {"weight_grams"}
`,
  "states.py": `from enum import Enum


class ParcelState(str, Enum):
    waiting = "waiting"
`,
  "base.py": `from pydantic import BaseModel, ConfigDict
from naming import key_for


class Root(BaseModel):
    model_config = ConfigDict(alias_generator=key_for)
`,
  "mid.py": `from base import Root
from settings import SHARED


class AppModel(Root):
    model_config = SHARED
    shared_note: str
`,
  "mixin.py": `from pydantic import computed_field


class Timed:
    sent_at: str
`,
  "fields.py": `from pydantic import Field


def coded(default=None):
    return Field(default, serialization_alias="codeSent")
`,
  "parcel.py": `from fields import coded
from mid import AppModel
from mixin import Timed
from states import ParcelState


class Courier(AppModel):
    full_name: str


class Parcel(Timed, AppModel):
    tracking_code: str
    parcel_state: ParcelState
    inner_code: str = coded()


Parcels = list[Parcel]
`,
  "parcels_api.py": `from fastapi import APIRouter
from parcel import Parcel, Parcels
from settings import EXCLUDED

router = APIRouter()


@router.get("/parcels", response_model=Parcels)
def list_parcels():
    pass


@router.get("/parcels/{id}", response_model=Parcel)
def show_parcel(id: str):
    parcel = find(id)
    return parcel


@router.post("/parcels", response_model=Parcel, response_model_exclude=EXCLUDED)
def save_parcel(parcel: Parcel):
    pass
`,
  "boxes_api.py": `from fastapi import APIRouter
from mid import AppModel
from parcel import Courier, Parcel

router = APIRouter()


class Box(AppModel):
    all_parcels: list[Parcel]
    sent_by: Courier


@router.get("/boxes/{id}", response_model=Box)
def show_box(id: str):
    pass


@router.put("/boxes/{id}", response_model=Box)
def save_box(id: str, box: Box):
    pass
`,
  "main.py": `from fastapi import FastAPI
import boxes_api
import parcels_api

app = FastAPI()
app.include_router(parcels_api.router)
app.include_router(boxes_api.router)
`,
};

interface Edit {
  file: string;
  from: string;
  to: string;
}

const EDITS: Record<string, Edit> = {
  "a field changed on a base model in another file": {
    file: "mid.py",
    from: "shared_note: str",
    to: "shared_memo: int",
  },
  "an alias generator changed on a base two files away": {
    file: "base.py",
    from: "alias_generator=key_for",
    to: "alias_generator=None",
  },
  "the generator a module re-exports changed": {
    file: "naming.py",
    from: "to_camel as key_for",
    to: "to_pascal as key_for",
  },
  "a computed field added to a mixin": {
    file: "mixin.py",
    from: "    sent_at: str\n",
    to: `    sent_at: str

    @computed_field
    @property
    def is_late(self) -> bool:
        return False
`,
  },
  "a route added to a file whose other routes are unchanged": {
    file: "parcels_api.py",
    from: '@router.post("/parcels",',
    to: `@router.get("/first-parcel", response_model=Parcel)
def first_parcel():
    pass


@router.post("/parcels",`,
  },
  "a route removed from the front of a file": {
    file: "parcels_api.py",
    from: `@router.get("/parcels", response_model=Parcels)
def list_parcels():
    pass


`,
    to: "",
  },
  "a setting changed in the constant a base's config is": {
    file: "settings.py",
    from: "populate_by_name=True",
    to: "populate_by_name=False",
  },
  "the attributes a route leaves out changed in another file": {
    file: "settings.py",
    from: '{"weight_grams"}',
    to: '{"tracking_code"}',
  },
  "a project function that gives a field its settings changed": {
    file: "fields.py",
    from: '"codeSent"',
    to: '"codeResent"',
  },
  "a member added to an enum a model has": {
    file: "states.py",
    from: '    waiting = "waiting"\n',
    to: '    waiting = "waiting"\n    sent = "sent"\n',
  },
  "the alias a response model is written as changed": {
    file: "parcel.py",
    from: "Parcels = list[Parcel]",
    to: "Parcels = list[Courier]",
  },
  "a model given another base": {
    file: "parcel.py",
    from: "class Parcel(Timed, AppModel):",
    to: "class Parcel(AppModel):",
  },
  "a base that stops being one of the library's models": {
    file: "base.py",
    from: "class Root(BaseModel):",
    to: "class Root:",
  },
  "a serializer added to a base": {
    file: "mid.py",
    from: "    shared_note: str\n",
    to: `    shared_note: str

    @model_serializer
    def sent(self):
        return {}
`,
  },
  "a function that starts returning a response": {
    file: "parcels_api.py",
    from: "    parcel = find(id)\n",
    to: "    parcel = RedirectResponse(id)\n",
  },
};

/** What some edits import, in place before them so that the import is not what changes. */
const IMPORTS: Record<string, string> = {
  "mid.py": "from pydantic import model_serializer\n",
  "parcels_api.py": "from fastapi.responses import RedirectResponse\n",
};

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-model-reads-"));
  for (const [name, source] of Object.entries(APP)) {
    fs.writeFileSync(path.join(dir, name), `${IMPORTS[name] ?? ""}${source}`);
  }
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

interface Run {
  text: string;
  diagnostic: CacheDiagnostic | undefined;
}

async function run(cached: boolean): Promise<Run> {
  let diagnostic: CacheDiagnostic | undefined;
  const { summaries } = await extractPythonProject({
    files: findPythonFiles(dir),
    roots: [dir],
    packs: [modelRoutePack(TEST_ROUTE_MODELS)],
    projectRoot: dir,
    onCacheDiagnostic: (each) => {
      diagnostic = each;
    },
    ...(cached ? {} : { cacheDir: null }),
  });
  return { text: JSON.stringify(summaries, null, 1), diagnostic };
}

/** Makes the edit, and returns what puts the file back. */
function apply({ file, from, to }: Edit): () => void {
  const full = path.join(dir, file);
  const source = fs.readFileSync(full, "utf8");
  expect(source).toContain(from);
  fs.writeFileSync(full, source.replace(from, to));
  return () => fs.writeFileSync(full, source);
}

describe("a cached run after an edit to what a route's models are read from", () => {
  for (const [name, edit] of Object.entries(EDITS)) {
    it(`writes what a cold run writes after ${name}`, async () => {
      const first = await run(true);
      expect(first.text).toBe((await run(false)).text);

      const undo = apply(edit);
      const cached = await run(true);
      const cold = await run(false);
      expect(cached.diagnostic?.kind).toBe("partial");
      expect(cached.text).toBe(cold.text);
      expect(cold.text).not.toBe(first.text);

      undo();
      expect((await run(true)).text).toBe(first.text);
    }, 60_000);
  }
});
