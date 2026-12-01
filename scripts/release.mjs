#!/usr/bin/env node
// release.mjs - publish every package at the version already committed.
//
//   node scripts/release.mjs --otp 123456
//   node scripts/release.mjs --dry-run
//
// The version comes out of the root package.json and nothing here
// changes it. Someone bumps it with `npm run bump` and commits that, so
// what reaches the registry is a number a pull request approved rather
// than one a workflow worked out on the runner.
//
// On Actions there is no password to type: npm mints a credential from
// the workflow's OIDC token, and there is no stored token behind it. The
// job's ability to mint one is checked before anything is written,
// because without it all 38 publishes fail with ENEEDAUTH and npm's
// error code alone does not say why. --verbose passes --loglevel verbose
// down to npm, the only place it accounts for the token exchange.
//
// The 38 packages share a single version, which preparePublish copies
// out of the root package.json into each of them.
//
// Two things make this survive a bad run. Publishing happens in
// parallel, because npm's one-time password is good for about thirty
// seconds and 38 sequential publishes outlast it. And a package already
// on the registry at this version is skipped, so a run that half
// finished can be repeated with a fresh password and will pick up only
// what is left.
//
// The skip check is not always right. npm's read path can trail its
// write path by minutes, so a package published moments ago still reads
// as missing. Publishing it again comes back with "cannot publish over
// the previously published versions", which this counts as success,
// because it is the registry saying the version is up.

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

const ROOT = path.resolve(import.meta.dirname, "..");
const ROOT_MANIFEST = path.join(ROOT, "package.json");

/** Where the packages go, and whose hostname the OIDC audience is built from. */
const REGISTRY =
  process.env.npm_config_registry ?? "https://registry.npmjs.org";

/** How many publishes run at once. Enough to finish inside one password. */
const CONCURRENCY = 10;

/** How long a `bin` package waits for its dependencies to read as published. */
const VISIBLE_TIMEOUT_MS = 2 * 60 * 1000;
const VISIBLE_POLL_MS = 5 * 1000;

const { values, positionals } = parseArgs({
  args: process.argv.slice(2),
  options: {
    otp: { type: "string" },
    "dry-run": { type: "boolean" },
    "skip-build": { type: "boolean" },
    verbose: { type: "boolean" },
  },
  allowPositionals: true,
});

const otp = values.otp;
const dryRun = values["dry-run"] === true;
const skipBuild = values["skip-build"] === true;
const verbose = values.verbose === true;

/** Whether this is the release workflow rather than someone's terminal. */
const onActions = process.env.GITHUB_ACTIONS === "true";

if (positionals.length > 0) {
  fail(
    `This publishes the committed version, so it takes no "${positionals[0]}".\n` +
      "  npm run bump patch     to raise the version, then commit it\n" +
      "  node scripts/release.mjs --otp 123456",
  );
}

const version = readJson(ROOT_MANIFEST).version;

console.log(`Releasing ${version}.\n`);

requireCleanTree();
requirePreparedManifests();

// Before 38 publishes are attempted, and while the message can still
// name the one thing that is missing. A dry run reports the same thing
// without stopping, so a rehearsal that says 38 packages would publish
// is not one that would have failed on auth.
checkPublishCredential({ fatal: !dryRun });

if (!skipBuild) {
  console.log("\nBuilding...");
  run("npm", ["run", "build"]);
}

// A private package ships inside `@suss/packs`, or is an adapter the CLI
// does not use yet. npm refuses to publish it, so asking would fail the
// release for something that is meant to stay unpublished.
const packages = findPackages()
  .map((dir) => ({ dir, manifest: readJson(path.join(dir, "package.json")) }))
  .filter(({ manifest }) => manifest.private !== true)
  .map(({ dir, manifest }) => ({
    dir,
    name: manifest.name,
    dependsOn: Object.keys(manifest.dependencies ?? {}),
    installed: manifest.bin !== undefined,
  }));

console.log(
  `\nChecking which of ${packages.length} packages are already at ${version}...`,
);
const pending = packages.filter(({ name }) => !isPublished(name, version));
const skipped = packages.length - pending.length;
if (skipped > 0) {
  console.log(`${skipped} already published at ${version}, skipping those.`);
}

if (pending.length === 0) {
  console.log(`\nEverything is already on the registry at ${version}.`);
  process.exit(0);
}

// Asking the registry for each package's credential is the only thing
// that proves the package will publish, so a dry run does it too.
const unpublishable = await packagesMissingAPublisher(
  pending.map(({ name }) => name),
);
if (unpublishable !== null && unpublishable.length > 0) {
  reportMissingPublishers(unpublishable, pending);
  process.exit(1);
}

if (dryRun) {
  console.log(`\nWould publish ${pending.length} packages:`);
  for (const { name } of pending) {
    console.log(`  ${name}`);
  }
  if (unpublishable !== null) {
    console.log("\nThe registry offered a credential for every one of them.");
  }
  process.exit(0);
}

if (otp === undefined && requiresOtp()) {
  fail(
    "npm wants a one-time password to publish.\n" +
      "  node scripts/release.mjs --otp <code from your authenticator>\n\n" +
      "Read the code as late as you can: publishing has to finish inside its window.",
  );
}

console.log(`\nPublishing ${pending.length} packages...`);
const results = await publishAll(pending);

const failures = results.filter((r) => !r.ok);
for (const { name, message } of failures) {
  console.error(`  failed  ${name}: ${message}`);
}

if (failures.length > 0) {
  // The summary above is a grep for npm's error code, which is enough
  // when publishes fail one at a time for their own reasons. When they
  // all fail the same way the cause is upstream of any one package, and
  // the code on its own says nothing, so one transcript goes out whole.
  const [first] = failures;
  console.error(`\n--- npm output for ${first.name} ---`);
  console.error(first.output.trimEnd());
  console.error(`--- end ${first.name} ---`);
  if (failures.length > 1) {
    console.error(
      failures.every((f) => f.message === first.message)
        ? `The other ${failures.length - 1} failed the same way.`
        : `${failures.length - 1} others failed, not all alike; the codes are above.`,
    );
  }

  explainFailures(failures);

  console.error(
    `\n${failures.length} of ${pending.length} did not publish. The ones that` +
      ` did are on the registry at ${version}.\n${
        onActions
          ? "Re-run this workflow; it will pick up only what is left."
          : "Re-run the same command with a fresh --otp; it will pick up only" +
            " what is left."
      }`,
  );
  process.exit(1);
}

const alreadyThere = results.filter((r) => r.alreadyThere).length;
console.log(
  `\nPublished ${pending.length - alreadyThere} packages at ${version}.` +
    (alreadyThere > 0
      ? ` ${alreadyThere} were already up from an earlier run.`
      : ""),
);
if (!onActions) {
  console.log(
    "\nStill to do: tag the commit these came from and write up the release.\n" +
      "The notes go to /tmp, because an untracked file in the tree would" +
      " stop the next release.\n" +
      `  node scripts/changelog.mjs --version ${version} --output /tmp/notes.md\n` +
      `  git tag -a v${version} -m v${version} && git push origin v${version}\n` +
      `  gh release create v${version} --title v${version} --notes-file /tmp/notes.md`,
  );
}

// ---------------------------------------------------------------------

function requireCleanTree() {
  const dirty = execFileSync("git", ["status", "--porcelain"], {
    cwd: ROOT,
    encoding: "utf8",
  }).trim();
  if (dirty === "") {
    return;
  }
  // A release that includes uncommitted work publishes something no
  // commit describes, and there is no way to get that version back.
  fail(
    "The working tree has uncommitted changes. Commit or stash them first, so" +
      " the release matches a commit.\n\n" +
      dirty,
  );
}

/**
 * Whether the packages agree with the root version and with each other.
 *
 * `npm run bump` leaves them that way. Somebody who edited the root
 * version by hand did not, and the packages would go out at whatever
 * they still say, which is the version already on the registry.
 */
function requirePreparedManifests() {
  try {
    execFileSync(
      "node",
      [path.join(ROOT, "scripts", "preparePublish.mjs"), "--check"],
      { cwd: ROOT, stdio: "inherit" },
    );
  } catch {
    fail(
      `The packages do not all say ${version}. Run \`npm run bump ${version}\` and` +
        " commit what it changes.",
    );
  }
}

function findPackages() {
  const found = [];
  const walk = (dir, depth) => {
    if (depth > 2) {
      return;
    }
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === "node_modules") {
        continue;
      }
      const child = path.join(dir, entry.name);
      if (fs.existsSync(path.join(child, "package.json"))) {
        found.push(child);
        continue;
      }
      walk(child, depth + 1);
    }
  };
  walk(path.join(ROOT, "packages"), 0);
  return found.sort();
}

function isPublished(name, version) {
  try {
    execFileSync("npm", ["view", `${name}@${version}`, "version"], {
      stdio: "pipe",
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether npm has any way to prove who it is, and stop now if it has none.
 *
 * Only decidable on Actions. On a laptop the credential lives in
 * ~/.npmrc, which this cannot read the way npm layers it, so npm stays
 * the judge there.
 */
function checkPublishCredential({ fatal }) {
  if (!onActions) {
    return;
  }

  // npm mints a short-lived credential from these, one per package, and
  // only for packages that name this workflow as a trusted publisher.
  // There is no token behind them, by choice.
  if (
    process.env.ACTIONS_ID_TOKEN_REQUEST_URL !== undefined &&
    process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN !== undefined
  ) {
    console.log("Credential: trusted publishing.");
    return;
  }

  const message =
    "the job cannot mint an OIDC token, so npm would have nothing to" +
    " publish with and all of it would fail with ENEEDAUTH.\n\n" +
    "`permissions: id-token: write` on the job is what allows it. Without" +
    " that, GitHub sets neither ACTIONS_ID_TOKEN_REQUEST_URL nor" +
    " ACTIONS_ID_TOKEN_REQUEST_TOKEN, and npm skips the exchange without" +
    " saying so.";

  if (fatal) {
    fail(message.charAt(0).toUpperCase() + message.slice(1));
  }
  console.log(`\nNot publishing, but note: ${message}\n`);
}

/**
 * The npm registry hands out a publishing credential one package at a
 * time, and only for a package that lists this repository and this
 * workflow as its trusted publisher on npmjs.com. Asking for one
 * mints a short-lived token and
 * writes nothing, so every package can be asked before the first
 * publish and a release that cannot finish publishes nothing.
 *
 * Documented in design/docs-internal/releasing.md, including what to do with
 * the packages a run turns down.
 */
async function packagesMissingAPublisher(names) {
  const idToken = await githubIdToken();
  if (idToken === null) {
    return null;
  }

  const asked = await Promise.all(
    names.map(async (name) => ({ name, ok: await canMintFor(name, idToken) })),
  );
  return asked.filter(({ ok }) => !ok).map(({ name }) => name);
}

/** The token GitHub signs for this job, which npm trades for a publishing one. */
async function githubIdToken() {
  const requestUrl = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const requestToken = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (requestUrl === undefined || requestToken === undefined) {
    return null;
  }

  const url = new URL(requestUrl);
  url.searchParams.set("audience", `npm:${new URL(REGISTRY).hostname}`);
  const response = await fetch(url.href, {
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${requestToken}`,
    },
  });
  if (!response.ok) {
    return null;
  }
  const body = await response.json();
  return typeof body.value === "string" ? body.value : null;
}

/** Whether the registry will hand this job a credential for one package. */
async function canMintFor(name, idToken) {
  // npm escapes the slash in a scoped name and leaves the @ alone.
  const escaped = name.replace("/", "%2f");
  const response = await fetch(
    new URL(`/-/npm/v1/oidc/token/exchange/package/${escaped}`, REGISTRY),
    {
      method: "POST",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${idToken}`,
      },
    },
  );
  if (!response.ok) {
    return false;
  }
  const body = await response.json().catch(() => ({}));
  return typeof body.token === "string";
}

/**
 * What a stopped release needs before somebody can fix it: which
 * packages the registry turned down, and which of the others would
 * install broken without them. The dependency is what hurt last time,
 * and reading it off the log took a while.
 */
function reportMissingPublishers(missing, pending) {
  console.error(
    `\n${missing.length} of ${pending.length} packages have no trusted publisher` +
      " for this workflow, so nothing was published:",
  );
  for (const name of missing) {
    console.error(`  ${name}`);
  }

  const turnedDown = new Set(missing);
  for (const { dir, name } of pending) {
    const manifest = readJson(path.join(dir, "package.json"));
    const blocked = Object.keys(manifest.dependencies ?? {}).filter((dep) =>
      turnedDown.has(dep),
    );
    if (blocked.length > 0) {
      console.error(
        `\n${name} depends on ${blocked.length} of them, so publishing the rest` +
          ` would leave ${name} uninstallable.`,
      );
    }
  }

  console.error(
    "\nOn npmjs.com, under the package's Settings and then Trusted Publisher," +
      " pick GitHub Actions and fill in nimbuscloud-ai, suss, and release.yml." +
      " Then run this again.",
  );
}

/** Say what a wall of identical failures is actually about. */
function explainFailures(failures) {
  if (!failures.every(({ message }) => message.includes("ENEEDAUTH"))) {
    return;
  }
  console.error(
    "\nENEEDAUTH is npm having no credential at all, not one being refused.",
  );
  if (!onActions) {
    console.error("Run `npm login` first.");
    return;
  }
  console.error(
    "Trusted publishing hands out a credential per package, and only to\n" +
      "packages that name this repository and this workflow on npmjs.com,\n" +
      "under the package's Settings. One never set up there gets nothing,\n" +
      "and there is no token behind it to fall back on." +
      (verbose
        ? ""
        : "\n\nRe-run with --verbose for npm's own account of the exchange."),
  );
}

/** Whether this account still needs a password on top of its token. */
function requiresOtp() {
  try {
    const profile = execFileSync("npm", ["profile", "get", "--json"], {
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    });
    return JSON.parse(profile).tfa?.mode === "auth-and-writes";
  } catch {
    // Nothing readable about the account, so let npm be the judge.
    return false;
  }
}

/**
 * People install the `bin` packages, and npm fails that install while
 * any dependency still reads as missing. So the libraries go first, and
 * each `bin` package waits until those read as published. A
 * password expires too soon to wait, so a laptop run only keeps the order.
 */
async function publishAll(pending) {
  const results = [];
  const progress = { done: 0, total: pending.length };
  for (const step of publishOrder(pending)) {
    const blocked = results.some((r) => !r.ok);
    if (blocked) {
      results.push(...step.map(notAttempted));
      continue;
    }
    if (otp === undefined && results.length > 0) {
      // Everything so far, since an install also needs the dependencies' own.
      await waitUntilVisible(results.map((r) => r.name));
    }
    results.push(...(await publishConcurrently(step, progress)));
  }
  return results;
}

/**
 * The libraries in one step, then each `bin` package once the `bin`
 * packages it depends on are out. The MCP server depends on the CLI.
 */
function publishOrder(pending) {
  const steps = [pending.filter((item) => !item.installed)];
  let left = pending.filter((item) => item.installed);
  while (left.length > 0) {
    const names = new Set(left.map((item) => item.name));
    const ready = left.filter(
      (item) => !item.dependsOn.some((dep) => names.has(dep)),
    );
    if (ready.length === 0) {
      fail(`These depend on each other in a cycle: ${[...names].join(", ")}`);
    }
    steps.push(ready);
    left = left.filter((item) => !ready.includes(item));
  }
  return steps.filter((step) => step.length > 0);
}

/**
 * Past the timeout the `bin` packages go out anyway. A few minutes of
 * failed installs costs less than a release left half published.
 */
async function waitUntilVisible(names) {
  const deadline = Date.now() + VISIBLE_TIMEOUT_MS;
  let missing = names;
  for (;;) {
    const shown = await Promise.all(missing.map(isVisible));
    missing = missing.filter((_, at) => !shown[at]);
    if (missing.length === 0) {
      return;
    }
    if (Date.now() > deadline) {
      console.log(
        `  ${missing.length} still read as missing, publishing anyway: ${missing.join(", ")}`,
      );
      return;
    }
    console.log(
      `  waiting for ${missing.length} to show up on the registry...`,
    );
    await new Promise((resolve) => setTimeout(resolve, VISIBLE_POLL_MS));
  }
}

/** The same read an install makes, one request per package. */
async function isVisible(name) {
  const url = `${REGISTRY}/${name.replace("/", "%2f")}/${version}`;
  try {
    return (await fetch(url)).ok;
  } catch {
    return false;
  }
}

function notAttempted({ name }) {
  return {
    name,
    ok: false,
    message: "not attempted, because a package before it did not publish",
    output: "",
  };
}

async function publishConcurrently(step, progress) {
  const queue = [...step];
  const results = [];

  const worker = async () => {
    for (;;) {
      const item = queue.shift();
      if (item === undefined) {
        return;
      }
      const result = await publishOne(item);
      results.push(result);
      progress.done += 1;
      process.stdout.write(
        `  ${label(result)} ${result.name}  (${progress.done}/${progress.total})\n`,
      );
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker),
  );
  return results;
}

function label(result) {
  if (!result.ok) {
    return "failed     ";
  }
  return result.alreadyThere ? "already up " : "published  ";
}

function publishOne({ dir, name }) {
  const publishArgs = ["publish", "--access", "public"];
  if (otp !== undefined) {
    publishArgs.push("--otp", otp);
  }
  // npm accounts for the OIDC token exchange at verbose and nowhere else,
  // so this is the only way to see why it came back with nothing. The
  // output is captured and printed only on failure, so it costs nothing.
  if (verbose) {
    publishArgs.push("--loglevel", "verbose");
  }

  return new Promise((resolve) => {
    const child = spawn("npm", publishArgs, { cwd: dir, stdio: "pipe" });
    let output = "";
    child.stdout.on("data", (d) => {
      output += String(d);
    });
    child.stderr.on("data", (d) => {
      output += String(d);
    });
    child.on("error", (err) =>
      resolve({ name, ok: false, message: String(err), output: String(err) }),
    );
    child.on("close", (code) => {
      if (code === 0) {
        resolve({ name, ok: true });
        return;
      }
      // The registry refuses to overwrite a version, and that refusal is
      // proof the version is up. It comes back on a retry because npm's
      // read path can trail its write path by several minutes, so the
      // skip check above still thinks the package is missing.
      if (/cannot publish over/.test(output)) {
        resolve({ name, ok: true, alreadyThere: true });
        return;
      }
      const line =
        output.split("\n").find((l) => /npm error (?:code |4|5)/.test(l)) ??
        output.split("\n").slice(-2)[0] ??
        `exit ${code}`;
      resolve({
        name,
        ok: false,
        message: line.replace(/^npm error /, "").trim(),
        output,
      });
    });
  });
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function run(bin, runArgs) {
  execFileSync(bin, runArgs, { cwd: ROOT, stdio: "inherit" });
}

function fail(message) {
  console.error(`\n${message}\n`);
  process.exit(1);
}
