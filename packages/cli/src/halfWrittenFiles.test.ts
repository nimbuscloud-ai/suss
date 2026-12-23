// Somebody is usually in the middle of a file when suss reads it. Each of
// four files is cut off at a sample of its tokens, and every time the run
// has to finish and leave the files beside it as they were.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Project, ScriptKind } from "ts-morph";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { webFetchPack } from "@suss/client-web";
import { expressFramework } from "@suss/framework-express";
import { reactFramework } from "@suss/framework-react";

import { ALONE, CUT, REST } from "./__fixtures__/halfWritten.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

/** Stopping at every token takes minutes. This stops at about fifty places in all. */
const STEP = 29;

let root: string;

const write = (name: string, text: string): void =>
  fs.writeFileSync(path.join(root, name), text);

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-half-written-"));
  fs.mkdirSync(path.join(root, "src"));
  for (const [name, text] of Object.entries({ ...REST, ...CUT })) {
    write(name, text);
  }
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

/** Where each token of a file ends. */
function tokenEnds(name: string, text: string): number[] {
  const file = new Project({ useInMemoryFileSystem: true }).createSourceFile(
    name,
    text,
    { scriptKind: name.endsWith("x") ? ScriptKind.TSX : ScriptKind.TS },
  );
  return file
    .getDescendants()
    .filter((node) => node.getChildCount() === 0 && node.getWidth() > 0)
    .map((node) => node.getEnd());
}

/**
 * What each unit in the files beside it does. The metadata is left out,
 * since it lists routes elsewhere in the project whose path is unknown.
 */
const fromAlone = (summaries: readonly BehavioralSummary[]) =>
  summaries
    .filter((one) => ALONE.some((name) => one.location.file.endsWith(name)))
    .map(({ identity, transitions, gaps }) => ({
      identity,
      transitions,
      gaps,
    }));

describe("a project where somebody is still typing", () => {
  it.each(Object.entries(CUT))(
    "is read while %s is cut off",
    async (name, text) => {
      const adapter = createTypeScriptAdapter({
        tsConfigFilePath: path.join(root, "tsconfig.json"),
        frameworks: [expressFramework(), reactFramework(), webFetchPack()],
        cacheDir: null,
      });
      const whole = fromAlone(await adapter.extractAll());
      expect(whole.map((one) => one.identity.name)).toContain("Counter");

      for (const end of tokenEnds(name, text).filter(
        (_, at) => at % STEP === 0,
      )) {
        write(name, text.slice(0, end));
        adapter.refresh([path.join(root, name)]);
        const read = await adapter
          .extractAll()
          .then(fromAlone, (error: Error) => error.message);
        expect(read, `cut after ${text.slice(end - 30, end)}`).toEqual(whole);
      }

      write(name, text);
    },
  );
});
