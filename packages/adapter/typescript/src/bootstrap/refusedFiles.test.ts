import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "../adapter.js";
import { TypeScriptWhySession } from "../facts/why.js";
import { stubEvidence } from "../stubEvidence.js";
import { createProjectWithoutTsconfig } from "./noTsconfigProject.js";
import { refusedFilesIn } from "./refusedFiles.js";

import type { PatternPack } from "@suss/extractor";

/** A pack without a gate, so a run with it loads every file. */
const EVERY_FILE: PatternPack = {
  name: "every-file",
  protocol: "http",
  languages: ["typescript"],
  discovery: [
    { kind: "handler", match: { type: "namedExport", names: ["sent"] } },
  ],
  terminals: [
    { kind: "return", match: { type: "returnStatement" }, extraction: {} },
  ],
  inputMapping: { type: "positionalParams", params: [] },
};

let dir = "";
const at = (name: string): string => path.join(dir, name);

/** Root can open a file whatever its permissions are. */
const isRoot = process.getuid?.() === 0;

const USES = `import { publish } from "ledger";
import { total } from "./shut";
export const sent = publish(total());
`;

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "refused-")));
  fs.writeFileSync(
    at("tsconfig.json"),
    JSON.stringify({ compilerOptions: { noLib: true }, include: ["*.ts"] }),
  );
  fs.writeFileSync(at("uses.ts"), USES);
  fs.writeFileSync(at("shut.ts"), "export const total = () => 1;\n");
  fs.chmodSync(at("shut.ts"), 0o000);
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("a file suss can't open, imported by one it can", () => {
  it.skipIf(isRoot)("is kept for a project without a tsconfig", () => {
    const { project } = createProjectWithoutTsconfig(dir);
    project.getTypeChecker().compilerObject;

    expect([...refusedFilesIn(project).keys()]).toEqual([at("shut.ts")]);
    expect(project.getSourceFile(at("uses.ts"))).toBeDefined();
  });

  it.skipIf(isRoot)("doesn't keep a stub from being drafted", () => {
    const evidence = stubEvidence({
      tsConfigFilePath: at("tsconfig.json"),
      packageName: "ledger",
    });
    expect(evidence.map(({ exportPath }) => exportPath)).toEqual([["publish"]]);
  });

  it.skipIf(isRoot)("doesn't keep a why question from an answer", () => {
    const session = new TypeScriptWhySession({ dir });
    expect(session.findExpression(at("uses.ts"), 3, "publish")).not.toBeNull();
  });

  it.skipIf(isRoot)(
    "makes a kept project start over once suss can",
    async () => {
      const kept = createTypeScriptAdapter({
        tsConfigFilePath: at("tsconfig.json"),
        frameworks: [EVERY_FILE],
        cacheDir: null,
        skipFailedFiles: true,
      });
      await kept.extractAll();
      expect(kept.refresh().startedOver).toBeNull();

      fs.chmodSync(at("shut.ts"), 0o644);

      expect(kept.refresh().startedOver).toContain("shut.ts can be opened now");
      await kept.extractAll();
      expect(kept.refresh().startedOver).toBeNull();

      fs.chmodSync(at("shut.ts"), 0o000);
      fs.utimesSync(at("shut.ts"), new Date(), new Date());
      expect(kept.refresh().startedOver).toContain("can't be opened now");
    },
  );
});
