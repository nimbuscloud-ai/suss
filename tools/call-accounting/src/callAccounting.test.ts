import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";

import { describe, expect, it } from "vitest";

import {
  accountForProject,
  type CallAccountingResult,
  createCallAccountingProject,
  describeDrops,
  unaccountedCalls,
} from "./callAccounting.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const WORKER_FILE = new URL("./callAccountingWorker.mjs", import.meta.url);

/**
 * A dropped call this check has already looked at and decided is not a
 * bug, keyed the way `keyOf` spells one.
 */
const EXEMPT: ReadonlySet<string> = new Set([
  // `/locks/kept` returned already when `owner` was set, and nothing writes the constant after that, so its second test never passes.
  `${path.join(REPO_ROOT, "fixtures/effect-placement/locks.ts")}:78:dynamo.send`,
]);

function resolveGlob(glob: string): string {
  return glob.startsWith("!")
    ? `!${path.join(REPO_ROOT, glob.slice(1))}`
    : path.join(REPO_ROOT, glob);
}

function projectOver(...globs: string[]) {
  return createCallAccountingProject(globs.map(resolveGlob));
}

// Collects packages' src/**/*.ts files, excluding tests, declarations, and dist/.
function collectPackageFiles(): string[] {
  const packagesDir = path.join(REPO_ROOT, "packages");
  const files: string[] = [];
  for (const entry of fs.readdirSync(packagesDir, {
    withFileTypes: true,
    recursive: true,
  })) {
    if (
      !entry.isFile() ||
      !entry.name.endsWith(".ts") ||
      entry.name.endsWith(".test.ts") ||
      entry.name.endsWith(".d.ts")
    ) {
      continue;
    }
    const fullPath = path.join(entry.parentPath, entry.name);
    const rel = path.relative(packagesDir, fullPath);
    const parts = rel.split(path.sep);
    if (
      !parts.includes("src") ||
      parts.includes("dist") ||
      parts.includes("node_modules")
    ) {
      continue;
    }
    files.push(fullPath);
  }
  return files.sort();
}

/**
 * Groups files by package root so intra-package relative imports stay inside
 * one `Project`, then balances shards by file count across workers.
 */
function shardByPackage(
  files: readonly string[],
  workerCount: number,
): string[][] {
  const packagesDir = path.join(REPO_ROOT, "packages");
  const byPackage = new Map<string, string[]>();
  const srcSegment = `${path.sep}src${path.sep}`;
  for (const file of files) {
    const rel = path.relative(packagesDir, file);
    const srcAt = rel.indexOf(srcSegment);
    const pkg = srcAt === -1 ? rel : rel.slice(0, srcAt);
    const group = byPackage.get(pkg);
    if (group === undefined) {
      byPackage.set(pkg, [file]);
    } else {
      group.push(file);
    }
  }

  const count = Math.max(1, Math.min(workerCount, byPackage.size));
  const shards: string[][] = Array.from({ length: count }, () => []);
  const sizes = new Array<number>(count).fill(0);
  const groups = [...byPackage.values()].sort((a, b) => b.length - a.length);
  for (const group of groups) {
    let minIndex = 0;
    for (let i = 1; i < count; i++) {
      if ((sizes[i] ?? 0) < (sizes[minIndex] ?? 0)) {
        minIndex = i;
      }
    }
    shards[minIndex]?.push(...group);
    sizes[minIndex] = (sizes[minIndex] ?? 0) + group.length;
  }
  return shards.filter((shard) => shard.length > 0);
}

interface WorkerShardOutput {
  readonly results: CallAccountingResult[];
  readonly filesRead: number;
}

function runWorkerShard(files: readonly string[]): Promise<WorkerShardOutput> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER_FILE, {
      workerData: files,
    });
    let output: WorkerShardOutput | undefined;
    worker.on("message", (msg: WorkerShardOutput) => {
      output = msg;
    });
    worker.on("error", reject);
    worker.on("exit", (code) => {
      if (code !== 0) {
        reject(new Error(`callAccountingWorker exited with code ${code}`));
        return;
      }
      if (output === undefined) {
        reject(
          new Error(
            `callAccountingWorker exited with code 0 without sending a result for ${files.length} files`,
          ),
        );
        return;
      }
      resolve(output);
    });
  });
}

describe("call accounting", () => {
  it("accounts for every call the invocation walk visits in the fixtures", () => {
    const project = projectOver("fixtures/**/*.ts", "fixtures/**/*.tsx");
    const results = accountForProject(project.getSourceFiles());
    const dropped = unaccountedCalls(results, EXEMPT);
    expect(dropped, describeDrops(dropped)).toEqual([]);
  });

  it("accounts for every call the invocation walk visits in suss's own packages", async () => {
    const packageFiles = collectPackageFiles();
    const workerCount = Math.min(4, os.availableParallelism());
    const shards = shardByPackage(packageFiles, workerCount);
    const shardOutputs = await Promise.all(shards.map(runWorkerShard));
    const filesRead = shardOutputs.reduce(
      (sum, shard) => sum + shard.filesRead,
      0,
    );
    expect(filesRead).toBe(packageFiles.length);
    const results = shardOutputs.flatMap((shard) => shard.results);
    expect(results.length).toBeGreaterThan(0);
    const dropped = unaccountedCalls(results, EXEMPT);
    expect(dropped, describeDrops(dropped)).toEqual([]);
  });
});
