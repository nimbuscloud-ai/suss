/**
 * How the packages of a framework app are installed, and where its
 * versions are written down. The manifest pins the version of each package
 * it asks for. Only Bundler runs code from a package, to compile it.
 */

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { escapeRegExp } from "./frameworkApps.js";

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

const VENV_PYTHON = ".venv/bin/python";

/** The version a line of a manifest or a lock file gives a package, such as `fastapi==0.168.4`. */
function versionInFile(
  file: string,
  name: string,
  line: (escapedName: string) => string,
): string | undefined {
  const text = fs.readFileSync(file, "utf8");
  return new RegExp(line(escapeRegExp(name)), "m").exec(text)?.[1];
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
  pip: {
    install: (dir) => {
      runOrThrow("python3", ["-m", "venv", ".venv"], dir);
      runOrThrow(
        VENV_PYTHON,
        [
          "-m",
          "pip",
          "install",
          "--quiet",
          "--disable-pip-version-check",
          "--only-binary",
          ":all:",
          "-r",
          "requirements.txt",
        ],
        dir,
      );
    },
    pinned: (dir, name) =>
      versionInFile(
        path.join(dir, "requirements.txt"),
        name,
        (escaped) => `^${escaped}==(\\S+)$`,
      ),
    installed: (dir, name) =>
      execFileSync(
        VENV_PYTHON,
        [
          "-c",
          "import sys, importlib.metadata as m; print(m.version(sys.argv[1]))",
          name,
        ],
        { cwd: dir, encoding: "utf8" },
      ).trim(),
  },
  bundler: {
    install: (dir) => {
      runOrThrow(
        "bundle",
        ["config", "set", "--local", "path", "vendor/bundle"],
        dir,
      );
      runOrThrow("bundle", ["install", "--quiet"], dir);
    },
    pinned: (dir, name) =>
      versionInFile(
        path.join(dir, "Gemfile"),
        name,
        (escaped) => `^gem "${escaped}", "([^"]+)"$`,
      ),
    installed: (dir, name) =>
      versionInFile(
        path.join(dir, "Gemfile.lock"),
        name,
        (escaped) => `^ {4}${escaped} \\((\\S+)\\)$`,
      ) ?? "unknown",
  },
  go: {
    install: (dir) => {
      runOrThrow("go", ["mod", "download"], dir);
      runOrThrow("go", ["build", "-o", ".app-bin", "."], dir);
    },
    // `go` is the standard library, whose version the go line gives.
    pinned: (dir, name) =>
      versionInFile(
        path.join(dir, "go.mod"),
        name,
        (escaped) => `^\\s*(?:require\\s+)?${escaped}\\s+(v?\\d\\S*)`,
      ),
    installed: (dir, name) =>
      execFileSync("go", ["list", "-m", "-f", "{{.Version}}", name], {
        cwd: dir,
        encoding: "utf8",
      }).trim() || "unknown",
  },
};
