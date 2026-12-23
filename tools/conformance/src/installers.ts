/**
 * How the packages of a framework app are installed, and where its
 * versions are written down. Install scripts never run, and the app's
 * manifest pins the exact version of each package it asks for.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import type { AppConfig } from "./frameworkApps.js";

interface Installer {
  install: (dir: string) => void;
  /** The version the manifest asks for. */
  pinned: (dir: string, name: string) => string | undefined;
  /** The version in an installed folder. */
  installed: (dir: string, name: string) => string;
}

interface PackageJson {
  version?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

function readPackageJson(dir: string): PackageJson {
  return JSON.parse(
    fs.readFileSync(path.join(dir, "package.json"), "utf8"),
  ) as PackageJson;
}

function runOrThrow(
  command: string,
  args: readonly string[],
  dir: string,
): void {
  const result = spawnSync(command, args, { cwd: dir, stdio: "inherit" });
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} exited ${result.status} in ${dir}.`,
    );
  }
}

export const INSTALLERS: Record<AppConfig["install"], Installer> = {
  npm: {
    install: (dir) =>
      runOrThrow(
        "npm",
        [
          "install",
          "--ignore-scripts",
          "--no-package-lock",
          "--no-audit",
          "--no-fund",
        ],
        dir,
      ),
    pinned: (dir, name) => {
      const { dependencies, devDependencies } = readPackageJson(dir);
      return dependencies?.[name] ?? devDependencies?.[name];
    },
    installed: (dir, name) =>
      readPackageJson(path.join(dir, "node_modules", name)).version ??
      "unknown",
  },
};
