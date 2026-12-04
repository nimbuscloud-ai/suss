/**
 * What a read of the whole project records it didn't read: each read's
 * note moved under its folder, and `project.incomplete.json` for what no
 * single read can see. The FastAPI pack is wrapped so that one of its
 * hooks throws on one file, as a pack with a bug would.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@suss/packs/fastapi", async (importOriginal) => {
  const actual = await importOriginal<{
    default: (options?: unknown) => Record<string, unknown>;
  }>();
  const throwsOnBilling = {
    kind: "handler",
    match: {
      type: "manifest",
      entries: (file: string) => {
        if (file.endsWith("billing.py")) {
          throw new Error("cannot read the billing routes");
        }
        return [];
      },
    },
  };
  return {
    ...actual,
    default: (options?: unknown) => {
      const pack = actual.default(options);
      const declared = (pack.declaredDiscovery ?? []) as unknown[];
      return { ...pack, declaredDiscovery: [...declared, throwsOnBilling] };
    },
  };
});

import { declaredReads, readProjectInto } from "./projectRead.js";
import { unreadRecordIn } from "./summaryFolder.js";

import type { BehavioralSummary, UnreadPart } from "@suss/behavioral-ir";

const scratches: string[] = [];

afterEach(() => {
  for (const one of scratches.splice(0)) {
    fs.rmSync(one, { recursive: true, force: true });
  }
});

function projectOf(files: Record<string, string>): string {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-project-unread-")),
  );
  scratches.push(root);
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  return root;
}

const PYPROJECT =
  '[project]\nname = "gadget-api"\ndependencies = ["fastapi"]\n';

const MAIN_PY = `from fastapi import FastAPI

app = FastAPI()


@app.get("/gadgets")
def list_gadgets():
    return []
`;

const BILLING_PY = `from fastapi import APIRouter

router = APIRouter()


@router.get("/invoices")
def list_invoices():
    return []
`;

async function readInto(root: string): Promise<{
  summaryDir: string;
  record: readonly UnreadPart[];
}> {
  const summaryDir = path.join(root, ".suss", "summaries");
  const noise = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    const reads = await declaredReads(root);
    await readProjectInto(root, summaryDir, reads, { quiet: true });
  } finally {
    noise.mockRestore();
  }
  return { summaryDir, record: unreadRecordIn(summaryDir) };
}

function summariesIn(summaryDir: string, file: string): BehavioralSummary[] {
  return JSON.parse(fs.readFileSync(path.join(summaryDir, file), "utf8"));
}

describe("a read of the whole project", () => {
  it("spells the file a pack threw on in a Python read of a subfolder the way that read's summaries spell theirs", async () => {
    const root = projectOf({
      "suss.json": JSON.stringify({
        version: 1,
        read: [
          {
            kind: "extract",
            language: "python",
            dir: "services/api",
            packs: ["fastapi"],
          },
        ],
      }),
      "services/api/pyproject.toml": PYPROJECT,
      "services/api/app/main.py": MAIN_PY,
      "services/api/app/billing.py": BILLING_PY,
    });

    const { summaryDir, record } = await readInto(root);

    const threw = record.filter((part) => part.kind === "packThrew");
    expect(threw).toEqual([
      expect.objectContaining({
        directory: "services/api",
        language: "python",
        files: ["app/billing.py"],
        pack: "fastapi",
        message: "cannot read the billing routes",
      }),
    ]);
    expect(
      summariesIn(summaryDir, "0-extract.json").map(
        (summary) => summary.location.file,
      ),
    ).toContain("app/main.py");
    expect(
      JSON.parse(
        fs.readFileSync(
          path.join(summaryDir, "0-extract.incomplete.json"),
          "utf8",
        ),
      ).read,
    ).toEqual({
      command: "suss extract --lang python --dir services/api -f fastapi",
      directory: "services/api",
    });
  }, 120_000);

  it("lists a contract file whose reader found nothing once, from the read of it", async () => {
    const root = projectOf({
      "suss.json": JSON.stringify({
        version: 1,
        read: [
          {
            kind: "extract",
            language: "python",
            dir: "services/api",
            packs: ["fastapi"],
          },
          { kind: "contract", from: "openapi", file: "docs/openapi.json" },
        ],
      }),
      "services/api/pyproject.toml": PYPROJECT,
      "services/api/app/main.py": MAIN_PY,
      "docs/openapi.json": JSON.stringify({
        openapi: "3.0.3",
        info: { title: "Gadgets", version: "1" },
        paths: {},
      }),
      "package.json": JSON.stringify({
        name: "gadget-console",
        dependencies: { express: "*" },
      }),
      "src/server.ts":
        'import express from "express";\nconst app = express();\napp.get("/health", (_req, res) => { res.json({ ok: true }); });\n',
    });

    const { record } = await readInto(root);

    expect(record.filter((part) => part.kind === "contractUnread")).toEqual([
      {
        kind: "contractUnread",
        directory: "docs",
        sides: [],
        reader: "openapi",
        file: "docs/openapi.json",
        reason: "the openapi reader didn't find anything it reads there",
      },
    ]);
  }, 120_000);

  it("lists a project deeper than init looks, and the Vue files in it once", async () => {
    const root = projectOf({
      "pyproject.toml": PYPROJECT,
      "app/main.py": MAIN_PY,
      "tools/web/apps/console/package.json": JSON.stringify({
        name: "@gadgets/console",
        dependencies: { axios: "*" },
      }),
      "tools/web/apps/console/src/api.ts":
        'import axios from "axios";\nexport const gadgets = () => axios.get("/gadgets");\n',
      "tools/web/apps/console/src/Panel.vue": "<template><div /></template>\n",
    });

    const { record } = await readInto(root);

    expect(
      record
        .filter(
          (part) =>
            part.kind === "projectNotRead" || part.kind === "formatNotRead",
        )
        .map(({ sides: _sides, ...facts }) => facts),
    ).toEqual([
      {
        kind: "formatNotRead",
        directory: "tools/web/apps/console",
        format: ".vue",
        count: 1,
      },
      {
        kind: "projectNotRead",
        workspace: "@gadgets/console",
        directory: "tools/web/apps/console",
        packs: ["axios"],
      },
    ]);
  }, 120_000);
});
