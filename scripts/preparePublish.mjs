#!/usr/bin/env node
// preparePublish.mjs: put every workspace package, and the files that
// follow a release, into a publishable state, and keep them there.
//
// Five things have to be true before `npm publish` does the right thing:
//
//   1. No package carries `private: true`, which npm refuses to publish.
//   2. Every package declares `publishConfig.access: "public"`, because a
//      scoped package defaults to restricted and the publish fails
//      without a paid org.
//   3. Cross-package dependencies name an exact version rather than "*".
//      "*" resolves locally under npm workspaces, so it looks fine here,
//      but a published package carrying it would install whatever the
//      latest release happens to be, including one built against a
//      different IR.
//   4. Cross-package peer dependencies carry a caret on that version.
//      A peer is resolved by whoever installs the package rather than by
//      the package, and since npm 7 it is installed rather than merely
//      warned about, so the range is a claim about what this release
//      works against and npm will act on it. "^" is that claim: it is
//      how the third-party peers here are already written, and it widens
//      on its own as the version grows. Below 0.1.0 it widens to
//      nothing: ^0.0.2 is >=0.0.2 <0.0.3, one version, which is the
//      right reading of a set that has promised no stability yet.
//   5. Every sibling a package imports at runtime is a dependency or a
//      peer. tsup copies an undeclared one into dist, frozen at build time.
//
// Run with --check to assert all of it without writing, which is what
// CI does. Run without arguments to fix it.

import fs from "node:fs";
import path from "node:path";

import { findManifests, PACKAGES_DIR, ROOT } from "./workspacePackages.mjs";

/** The version every package publishes at. One number for the whole set. */
const VERSION = JSON.parse(
  fs.readFileSync(path.join(ROOT, "package.json"), "utf8"),
).version;

/**
 * The packages that install ts-morph rather than asking for one. The
 * adapter parses, and the CLI builds the project it parses from, so
 * both need a copy in hand; everything else works on nodes they made.
 */
const OWNS_TS_MORPH = ["@suss/adapter-typescript", "@suss/cli"];

/**
 * The packages `@suss/packs` bundles, read off its entry files.
 *
 * Each of those is built into `@suss/packs` and published inside it, so
 * publishing it again on its own would ship the same code twice under
 * two names. They stay `private: true`, and this is derived rather than
 * listed so that a pack added to or dropped from `@suss/packs` needs no
 * second edit here.
 */
const BUNDLED_INTO_PACKS = new Set(
  fs
    .readdirSync(path.join(PACKAGES_DIR, "packs", "src"))
    .filter((entry) => entry.endsWith(".ts"))
    .flatMap((entry) => [
      ...fs
        .readFileSync(path.join(PACKAGES_DIR, "packs", "src", entry), "utf8")
        .matchAll(/from "(@suss\/[\w-]+)"/g),
    ])
    .map((match) => match[1]),
);

/**
 * The language adapters the CLI does not depend on yet.
 *
 * Nobody reaches an adapter except through the CLI, and npm will not take
 * a package's first version over trusted publishing. So an adapter the
 * CLI does not use stays private, and releases go out without it. The
 * release that adds it to the CLI publishes its first version by hand,
 * as design/docs-internal/releasing.md says.
 */
const ADAPTERS_THE_CLI_DOES_NOT_USE = adaptersTheCliDoesNotUse();

function heldBack(count) {
  if (count === 1) {
    return "1 adapter the CLI does not use yet stays private";
  }

  return `${count} adapters the CLI does not use yet stay private`;
}

function adaptersTheCliDoesNotUse() {
  const cli = readJson(path.join(PACKAGES_DIR, "cli", "package.json"));
  const used = new Set(Object.keys(cli.dependencies ?? {}));
  const adapters = path.join(PACKAGES_DIR, "adapter");
  return new Set(
    fs
      .readdirSync(adapters)
      .map((dir) => path.join(adapters, dir, "package.json"))
      .filter((file) => fs.existsSync(file))
      .map((file) => readJson(file).name)
      .filter((name) => !used.has(name)),
  );
}

/** The one ts-morph every pack has to agree with: the adapter's. */
const TS_MORPH_RANGE = JSON.parse(
  fs.readFileSync(
    path.join(PACKAGES_DIR, "adapter", "typescript", "package.json"),
    "utf8",
  ),
).dependencies["ts-morph"];

/** Every source file under `dir` that isn't a test or a fixture of one. */
function sourceFiles(dir) {
  if (!fs.existsSync(dir)) {
    return [];
  }
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "__fixtures__" ? [] : sourceFiles(file);
    }
    return /\.(ts|tsx|mts)$/.test(entry.name) &&
      !/\.(test|spec)\./.test(entry.name)
      ? [file]
      : [];
  });
}

/**
 * The sibling packages a package's compiled output loads. A type-only
 * import is erased at build time, so it is left out.
 */
function runtimeSiblingImports(packageDir) {
  const names = new Set();
  for (const file of sourceFiles(path.join(packageDir, "src"))) {
    const source = fs.readFileSync(file, "utf8");
    const statements = source.matchAll(
      /^(?:import|export)\s+(type\s+)?(?:[^;'"]|"[^"]*"|'[^']*')*?from\s+"(@suss\/[\w-]+)"/gm,
    );
    for (const [, typeOnly, name] of statements) {
      if (!typeOnly) {
        names.add(name);
      }
    }
  }
  return names;
}

/** Rewrite one manifest. Returns the list of what it changed. */
function prepare(manifest, { write }) {
  const raw = fs.readFileSync(manifest, "utf8");
  const pkg = JSON.parse(raw);
  const changes = [];

  // A bundled pack ships inside `@suss/packs` rather than under its own
  // name, so it stays private and never wants publishConfig. It does
  // want the version and the dependency ranges below: leaving those at
  // the last release pins it to registry copies of its own siblings,
  // and it then builds against a published version of the workspace it
  // lives in.
  const bundled = BUNDLED_INTO_PACKS.has(pkg.name);
  if (bundled && pkg.private !== true) {
    changes.push("bundled into @suss/packs but not private");
  }

  const unused = ADAPTERS_THE_CLI_DOES_NOT_USE.has(pkg.name);
  if (unused && pkg.private !== true) {
    changes.push("an adapter the CLI does not use yet, but not private");
    if (write) {
      pkg.private = true;
    }
  }

  if (!bundled && !unused && pkg.private === true) {
    changes.push("private: true");
    if (write) {
      delete pkg.private;
    }
  }

  if (pkg.version !== VERSION) {
    changes.push(`version ${pkg.version} -> ${VERSION}`);
    if (write) {
      pkg.version = VERSION;
    }
  }

  if (!bundled && pkg.publishConfig?.access !== "public") {
    changes.push("missing publishConfig.access");
    if (write) {
      pkg.publishConfig = { ...pkg.publishConfig, access: "public" };
    }
  }

  // A dependency is resolved for the consumer, so it gives the one
  // version this release was built against. A peer is resolved by the
  // consumer, so it gives the range this release works against. A dev
  // dependency reaches no consumer at all, and npm fetches a sibling from
  // the registry rather than linking it whenever the version disagrees,
  // so an exact one breaks the workspace the moment a bump lands. `*`
  // links whatever the workspace has and never goes stale.
  for (const [field, want] of [
    ["dependencies", VERSION],
    ["devDependencies", "*"],
    ["peerDependencies", `^${VERSION}`],
  ]) {
    const deps = pkg[field];
    if (deps === undefined) {
      continue;
    }
    for (const [name, range] of Object.entries(deps)) {
      if (!name.startsWith("@suss/") || range === want) {
        continue;
      }
      changes.push(`${field}.${name} ${range} -> ${want}`);
      if (write) {
        deps[name] = want;
      }
    }
  }

  // `@suss/packs` bundles its packs on purpose, so those imports are
  // the one place an undeclared sibling is meant to be copied in.
  const declared = new Set([
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.peerDependencies ?? {}),
  ]);
  for (const name of runtimeSiblingImports(path.dirname(manifest))) {
    if (declared.has(name) || name === pkg.name) {
      continue;
    }
    if (pkg.name === "@suss/packs" && BUNDLED_INTO_PACKS.has(name)) {
      continue;
    }
    changes.push(
      `imports ${name} at runtime but does not declare it, so tsup bundles a copy into dist`,
    );
    if (write) {
      const deps = { ...pkg.dependencies, [name]: VERSION };
      pkg.dependencies = Object.fromEntries(
        Object.keys(deps)
          .sort()
          .map((key) => [key, deps[key]]),
      );
      delete pkg.devDependencies?.[name];
    }
  }

  // A pack calls ts-morph's type guards on nodes the adapter's parser
  // made. Those guards compare a kind number against the SyntaxKind of
  // whichever copy the pack imported, and the numbers move between
  // TypeScript versions, so a second copy says no to every question and
  // every recognizer quietly matches nothing. One copy is the only
  // arrangement that works, and a peer range equal to the adapter's is
  // how npm is told to install one.
  const tsMorph = pkg.peerDependencies?.["ts-morph"];
  if (tsMorph !== undefined && tsMorph !== TS_MORPH_RANGE) {
    changes.push(`peerDependencies.ts-morph ${tsMorph} -> ${TS_MORPH_RANGE}`);
    if (write) {
      pkg.peerDependencies["ts-morph"] = TS_MORPH_RANGE;
    }
  }

  if (
    pkg.dependencies?.["ts-morph"] !== undefined &&
    !OWNS_TS_MORPH.includes(pkg.name)
  ) {
    changes.push(
      `dependencies.ts-morph installs a second copy; declare it as a peer at ${TS_MORPH_RANGE}`,
    );
  }

  if (write && changes.length > 0) {
    fs.writeFileSync(manifest, `${JSON.stringify(pkg, null, 2)}\n`);
  }
  return changes;
}

/**
 * The docs pages, the agent setup prompt and each action's README. The
 * changelog is left out, since its old entries quote the tags of their day,
 * and so is the built site under `.vitepress`.
 */
function filesThatPinTheAction() {
  const docs = path.join(ROOT, "docs");
  const changelog = path.join("reference", "changelog.md");
  const pages = fs
    .readdirSync(docs, { recursive: true })
    .filter(
      (rel) =>
        /\.(md|txt)$/.test(rel) &&
        !rel.startsWith(".vitepress") &&
        rel !== changelog,
    )
    .map((rel) => path.join(docs, rel));
  const actions = path.join(ROOT, ".github", "actions");
  const readmes = fs
    .readdirSync(actions)
    .map((name) => path.join(actions, name, "README.md"))
    .filter((file) => fs.existsSync(file));
  return [...pages, ...readmes];
}

const check = process.argv.includes("--check");
const manifests = findManifests(PACKAGES_DIR);
let problems = 0;

/**
 * Keep one file outside the manifests in step with this release.
 * `wrong` says what is off, or is null when the file is right. --check
 * reports it, and a plain run calls `fix` to rewrite the file.
 *
 * @param {string} file
 * @param {string | null} wrong
 * @param {() => void} fix
 */
function keepInStep(file, wrong, fix) {
  if (wrong === null) {
    return;
  }

  const rel = path.relative(ROOT, file);
  if (check) {
    problems += 1;
    process.stdout.write(`  ${rel}: ${wrong}\n`);
    return;
  }

  fix();
  process.stdout.write(`fixed ${rel}: ${wrong}\n`);
}

/**
 * A committed copy of a file that ships somewhere the original cannot
 * reach, such as inside an npm package or a plugin folder.
 *
 * @param {string} source
 * @param {string} copy
 */
function keepCopy(source, copy) {
  const want = fs.readFileSync(source, "utf8");
  const same = fs.existsSync(copy) && fs.readFileSync(copy, "utf8") === want;
  keepInStep(
    copy,
    same ? null : `out of date with ${path.relative(ROOT, source)}`,
    () => {
      fs.mkdirSync(path.dirname(copy), { recursive: true });
      fs.writeFileSync(copy, want);
    },
  );
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function writeJson(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

// npm ships only a LICENSE inside the package directory, so each package
// keeps a committed copy of the root one, and a fresh clone is already
// publishable.
const LICENSE_FILE = path.join(ROOT, "LICENSE");

// AGENTS.md stays at the repo root, and @suss/cli ships a copy so an npm
// install has it too.
keepCopy(
  path.join(ROOT, "AGENTS.md"),
  path.join(PACKAGES_DIR, "cli", "AGENTS.md"),
);

// The plugin folder is all a plugin install gets, so the suss skill
// ships inside it as well as at skills/, where skill installers look.
const PLUGIN_DIR = path.join(ROOT, "plugins", "supervisor");
keepCopy(
  path.join(ROOT, "skills", "suss", "SKILL.md"),
  path.join(PLUGIN_DIR, "skills", "suss", "SKILL.md"),
);
keepCopy(
  path.join(ROOT, "docs", "public", "mark.svg"),
  path.join(PLUGIN_DIR, "assets", "icon.svg"),
);

// The Claude Code plugin falls back to the suss release with its own
// version, so that version has to move with every release.
const pluginManifest = path.join(PLUGIN_DIR, ".claude-plugin", "plugin.json");
const plugin = readJson(pluginManifest);
keepInStep(
  pluginManifest,
  plugin.version === VERSION
    ? null
    : `version ${plugin.version}, not ${VERSION}`,
  () => {
    plugin.version = VERSION;
    writeJson(pluginManifest, plugin);
  },
);

// The MCP registry takes a server.json only when its name is the mcpName
// of the npm package it lists, at a version npm already has.
const mcpDir = path.join(PACKAGES_DIR, "mcp");
const serverFile = path.join(mcpDir, "server.json");
const server = readJson(serverFile);
const { name: mcpPackage, mcpName } = readJson(
  path.join(mcpDir, "package.json"),
);
keepInStep(serverFile, serverJsonProblem(server, mcpPackage, mcpName), () => {
  server.name = mcpName;
  server.version = VERSION;
  for (const entry of server.packages ?? []) {
    if (entry.identifier === mcpPackage) {
      entry.version = VERSION;
    }
  }
  writeJson(serverFile, server);
});

/** What is wrong with server.json for this release, or null. */
function serverJsonProblem(server, mcpPackage, mcpName) {
  if (server.name !== mcpName) {
    return `name ${server.name}, not ${mcpPackage}'s mcpName ${mcpName}`;
  }

  const listed = (server.packages ?? []).filter(
    (entry) => entry.identifier === mcpPackage,
  );
  if (listed.length === 0) {
    return `lists no ${mcpPackage} package`;
  }

  const stale = [server, ...listed].find((entry) => entry.version !== VERSION);
  if (stale !== undefined) {
    return `version ${stale.version}, not ${VERSION}`;
  }

  return null;
}

// The docs pin the GitHub Action to a release tag, so a workflow copied
// from them runs the action from the same release as the CLI it installs.
// Those tags move with every release, as the plugin's version does.
const ACTION_PIN =
  /(nimbuscloud-ai\/suss\/\.github\/actions\/[\w-]+@v|`@v)\d+\.\d+\.\d+/g;
for (const file of filesThatPinTheAction()) {
  const text = fs.readFileSync(file, "utf8");
  const pinned = text.replace(ACTION_PIN, `$1${VERSION}`);
  keepInStep(
    file,
    pinned === text
      ? null
      : `pins the action to a release other than ${VERSION}`,
    () => {
      fs.writeFileSync(file, pinned);
    },
  );
}

for (const manifest of manifests) {
  keepCopy(LICENSE_FILE, path.join(path.dirname(manifest), "LICENSE"));

  const changes = prepare(manifest, { write: !check });
  if (changes.length === 0) {
    continue;
  }
  problems += changes.length;
  const rel = path.relative(ROOT, manifest);
  for (const change of changes) {
    process.stdout.write(`${check ? "  " : "fixed "}${rel}: ${change}\n`);
  }
}

if (check && problems > 0) {
  process.stderr.write(
    `\n${problems} ${problems === 1 ? "package field is" : "package fields are"} not ready to publish. Run \`node scripts/preparePublish.mjs\` to fix them.\n`,
  );
  process.exit(1);
}

process.stdout.write(
  problems === 0
    ? `All ${manifests.length - BUNDLED_INTO_PACKS.size - ADAPTERS_THE_CLI_DOES_NOT_USE.size} packages are ready to publish at ${VERSION}, ${BUNDLED_INTO_PACKS.size} ship inside @suss/packs, and ${heldBack(ADAPTERS_THE_CLI_DOES_NOT_USE.size)}.\n`
    : `\nUpdated ${manifests.length} packages to publish at ${VERSION}.\n`,
);
