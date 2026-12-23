/** Extracts one program the way `suss extract` does, with the packs a seed lists. */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Project } from "ts-morph";

import { extractPythonProject } from "@suss/adapter-python";
import { extractRubyProject } from "@suss/adapter-ruby";
import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { createTestProject, testCompilerOptions } from "@suss/test-project";

import { HANDLER_PACK } from "../extract.js";
import { HANDLER } from "./calls.js";

import type { PythonPack } from "@suss/adapter-python";
import type { RubyPack } from "@suss/adapter-ruby";
import type { DeclaredDiscoveryPattern, PatternPack } from "@suss/extractor";
import type { Program } from "./program.js";
import type { ProgramSeed } from "./seed.js";

type Reader = ProgramSeed["read"];

const SCRIPT = /^(?!.*node_modules).*\.[jt]sx?$/;

export function typescriptReader(packs: () => PatternPack[]): Reader {
  return async (program) => {
    const project = createTestProject();
    for (const [file, source] of Object.entries(program)) {
      if (SCRIPT.test(file)) {
        project.createSourceFile(file, source);
      } else {
        project.getFileSystem().writeFileSync(file, source);
      }
    }
    return createTypeScriptAdapter({
      project,
      frameworks: packs(),
      cacheDir: null,
    }).extractAll();
  };
}

/** Writes the program to a folder of its own for as long as `read` takes. */
async function onDisk<T>(
  program: Program,
  read: (root: string, files: string[]) => Promise<T>,
): Promise<T> {
  // The temporary folder is a link on macOS, and packs compare the paths behind links.
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-indirection-")),
  );
  try {
    const files = Object.entries(program).map(([name, source]) => {
      const file = path.join(root, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, source);
      return file;
    });
    return await read(root, files);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/** For a pack that reads files beside the source, such as a template. */
export function typescriptReaderOnDisk(packs: () => PatternPack[]): Reader {
  return (program) =>
    onDisk(program, async (root, files) => {
      const project = new Project({ compilerOptions: testCompilerOptions });
      project.addSourceFilesAtPaths(files.filter((file) => SCRIPT.test(file)));
      return createTypeScriptAdapter({
        project,
        frameworks: packs(),
        projectRoot: root,
        cacheDir: null,
      }).extractAll();
    });
}

export function pythonReader(packs: (root: string) => PythonPack[]): Reader {
  return (program) =>
    onDisk(program, async (root, files) => {
      const { summaries } = await extractPythonProject({
        files: files.filter((file) => file.endsWith(".py")),
        packs: packs(root),
        projectRoot: root,
        workspaceRoot: root,
        cacheDir: null,
      });
      return summaries;
    });
}

export function rubyReader(packs: (root: string) => RubyPack[]): Reader {
  return (program) =>
    onDisk(program, async (root, files) => {
      const { summaries } = await extractRubyProject({
        files: files.filter((file) => file.endsWith(".rb")),
        packs: packs(root),
        projectRoot: root,
        workspaceRoot: root,
        cacheDir: null,
      });
      return summaries;
    });
}

/** Finds the function a program with a call starts in, so it doesn't need a web framework around it. */
const HANDLERS: DeclaredDiscoveryPattern[] = [
  {
    kind: "handler",
    match: {
      type: "manifest",
      entries: (file) =>
        /main\.(?:py|rb)$/.test(file)
          ? [{ path: [HANDLER], units: [{ kind: "handler", name: HANDLER }] }]
          : [],
    },
  },
];

const HANDLER_PARTS = {
  name: "indirection-handler",
  protocol: "in-process",
  discovery: [],
  declaredDiscovery: HANDLERS,
};

/** Reads a program with one call, whose main file has a function called `handler`. */
export const CALL_READERS = {
  typescript: (...packs: ReadonlyArray<() => PatternPack>) =>
    typescriptReader(() => [HANDLER_PACK, ...packs.map((one) => one())]),
  python: (...packs: ReadonlyArray<() => PythonPack>) =>
    pythonReader(() => [HANDLER_PARTS, ...packs.map((one) => one())]),
  ruby: (...packs: ReadonlyArray<() => RubyPack>) =>
    rubyReader(() => [HANDLER_PARTS, ...packs.map((one) => one())]),
};
