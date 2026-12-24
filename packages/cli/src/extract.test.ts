import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { safeParseSummaries } from "@suss/behavioral-ir";
import { createCodeHasher } from "@suss/extractor";

import { partsBeside } from "./__fixtures__/unreadNote.js";
import {
  BUILTIN_FRAMEWORKS,
  builtinDeclarations,
  extract,
  formatCacheDiagnostic,
  formatEmptyLanguageRun,
  incompletenessPathFor,
  languageOfPack,
  languageOfRun,
  packSpecFrom,
  parseFrameworkSpec,
  relativizeRenderTargets,
  relativizeSummaryPaths,
  resolveFramework,
  resolvePythonPack,
  resolveRubyPack,
  resolveSource,
  UsageError,
} from "./extract.js";
import { parseLanguage } from "./language.js";
import { stubOverlayOf } from "./stubs.js";

import type { BehavioralSummary, RenderNode } from "@suss/behavioral-ir";
import type { CacheDiagnostic } from "@suss/extractor";
import type { Ecosystem, PackDeclaration, PackLanguage } from "@suss/ir-core";
import type { Language } from "./language.js";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
);
const pythonFixture = path.join(repoRoot, "fixtures", "python-webapp");
const rubyFixture = path.join(repoRoot, "fixtures", "ruby-graphql");

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeConfig(contents: string): string {
  const dir = makeTempDir("suss-pack-config-");
  const file = path.join(dir, "pack.json");
  fs.writeFileSync(file, contents);
  return file;
}

function codeHashOf(specifier: string): string {
  return createCodeHasher().codeHash(
    fileURLToPath(import.meta.resolve(specifier)),
  );
}

/**
 * The config a pack refuses to run without, taken from what the pack
 * declares. `suss init` prints that same example, so a pack whose
 * declaration is missing it hands somebody a command that fails on the
 * first line. The test below checks each one.
 */
async function configuredExamples(): Promise<Record<string, unknown>> {
  const examples: Record<string, unknown> = {};
  for (const { name, declares } of await builtinDeclarations()) {
    if (declares.configuration !== undefined) {
      examples[name] = declares.configuration.example;
    }
  }
  return examples;
}

const CONFIG_FOR: Record<string, unknown> = await configuredExamples();

/** A pack in a language the CLI doesn't run has no resolver, so its factory is called with the options it asks for. */
async function loadAnyPack(name: string): Promise<{ name: string }> {
  const config = CONFIG_FOR[name];
  const language = parseLanguage(languageOfPack(name));
  if (language === null) {
    const module = (await import(BUILTIN_FRAMEWORKS[name] as string)) as {
      default: (options?: unknown) => { name: string };
    };
    return module.default(config);
  }

  const spec =
    config === undefined
      ? name
      : `${name}=${writeConfig(JSON.stringify(config))}`;

  const resolve: Record<Language, (spec: string) => Promise<{ name: string }>> =
    {
      typescript: resolveFramework,
      python: resolvePythonPack,
      ruby: resolveRubyPack,
    };
  return await resolve[language](spec);
}

/** The language a pack says it reads, by what it ships with or the manifest its library is listed in. */
function declaredLanguage(declares: PackDeclaration): PackLanguage | undefined {
  const ofEcosystem: Record<Ecosystem, PackLanguage> = {
    npm: "typescript",
    pypi: "python",
    rubygems: "ruby",
    crates: "rust",
    go: "go",
  };
  const [first] = declares.dependencies;
  return (
    declares.shippedWith ??
    (first === undefined ? undefined : ofEcosystem[first.ecosystem])
  );
}

describe("resolveFramework", () => {
  it("loads a built-in pack by the name the CLI flag takes", async () => {
    const pack = await resolveFramework("nextjs");
    expect(pack.name).toBe("nextjs");
  });

  it("says which names it knows when given one it does not", async () => {
    await expect(resolveFramework("nuxt")).rejects.toThrow(/nextjs/);
  });

  it("names what it tried to import", async () => {
    await expect(resolveFramework("nuxt")).rejects.toThrow(
      /@suss\/framework-nuxt/,
    );
  });

  it("takes a scoped name, which is the only way to reach a pack outside the framework- prefix", async () => {
    const pack = await resolveFramework("@suss/runtime-node");
    expect(pack.name.length).toBeGreaterThan(0);
  });

  it("stops at a pack that still has an older suss's fields, with what to change", async () => {
    const file = path.join(makeTempDir("suss-older-pack-"), "pack.mjs");
    fs.writeFileSync(
      file,
      `export default () => ({
        name: "acme-web",
        discovery: [{ wraps: { method: "use", targetPosition: 0, variadic: true } }],
      });`,
    );
    const stopped = await resolveFramework(file).catch((err: unknown) => err);
    expect(stopped).toBeInstanceOf(UsageError);
    expect((stopped as Error).message.split("\n")).toEqual([
      expect.stringContaining(
        "The acme-web pack was written for an older version of suss",
      ),
      expect.stringContaining("`use`: replace `variadic: true`"),
      expect.stringContaining('`use`: add `runs: "whereverWritten"`'),
    ]);
  });

  it("hands a pack the config the flag names", async () => {
    const file = writeConfig(
      JSON.stringify({ requiresImport: ["@acme/signing"] }),
    );
    const pack = await resolveFramework(`aws-dynamodb=${file}`);
    expect(pack.requiresImport).toContain("@acme/signing");
  });

  it("stamps a configured pack with a version the config changes", async () => {
    const gate = (module: string) =>
      JSON.stringify({ requiresImport: [module] });

    const plain = await resolveFramework("aws-dynamodb");
    const configured = await resolveFramework(
      `aws-dynamodb=${writeConfig(gate("@acme/signing"))}`,
    );
    const other = await resolveFramework(
      `aws-dynamodb=${writeConfig(gate("@acme/ledger"))}`,
    );

    expect(configured.version).not.toBe(plain.version);
    expect(other.version).not.toBe(configured.version);
  });

  it("stamps a pack with a hash of the code it loaded", async () => {
    const pack = await resolveFramework("apollo-client");

    expect(pack.version).toContain(codeHashOf("@suss/packs/apollo-client"));
    expect(pack.version).not.toContain(codeHashOf("@suss/packs/fetch"));
  });

  it("gives two packs resolved in one process their own code hash", async () => {
    const apollo = await resolveFramework("apollo-client");
    const web = await resolveFramework("fetch");

    expect(apollo.version).toContain(codeHashOf("@suss/packs/apollo-client"));
    expect(web.version).toContain(codeHashOf("@suss/packs/fetch"));
  });

  it("keeps the config in the stamp alongside the code", async () => {
    const configured = await resolveFramework(
      `aws-dynamodb=${writeConfig('{"requiresImport":["@acme/signing"]}')}`,
    );
    const plain = await resolveFramework("aws-dynamodb");
    const code = codeHashOf("@suss/packs/aws-dynamodb");

    expect(plain.version).toContain(code);
    expect(configured.version).toContain(code);
    expect(configured.version).not.toBe(plain.version);
  });

  it("stamps the same config the same way whatever order it is written in", async () => {
    const one = await resolveFramework(
      `prisma=${writeConfig('{"storageSystem":"mysql","scope":"reporting"}')}`,
    );
    const two = await resolveFramework(
      `prisma=${writeConfig('{"scope":"reporting","storageSystem":"mysql"}')}`,
    );

    expect(two.version).toBe(one.version);
  });

  it("stamps a config that spells out the checkout's own paths the same in every worktree", async () => {
    const main = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "suss-config-checkout-")),
    );
    const linked = `${main}-linked`;
    const git = (...args: string[]): void => {
      execFileSync("git", args, { cwd: main, stdio: "ignore" });
    };
    fs.mkdirSync(path.join(main, "app"));
    fs.mkdirSync(path.join(main, "config"));
    fs.writeFileSync(path.join(main, "app", "application.rb"), "");
    fs.writeFileSync(path.join(main, "config", "routes.rb"), "");
    git("init", "-q");
    git("add", ".");
    git(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.com",
      "commit",
      "-qm",
      "first",
    );
    git("worktree", "add", "-q", linked);
    const versionIn = async (checkout: string): Promise<string | undefined> => {
      const cwd = vi.spyOn(process, "cwd").mockReturnValue(checkout);
      try {
        const config = {
          root: path.join(checkout, "app"),
          routesFile: path.join(checkout, "config", "routes.rb"),
        };
        const pack = await resolveRubyPack(
          `rails=${writeConfig(JSON.stringify(config))}`,
        );
        return pack.version;
      } finally {
        cwd.mockRestore();
      }
    };

    try {
      expect(await versionIn(linked)).toBe(await versionIn(main));
    } finally {
      fs.rmSync(main, { recursive: true, force: true });
      fs.rmSync(linked, { recursive: true, force: true });
    }
  });

  it("names every framework pack the CLI ships with, and loads each", async () => {
    const manifest = JSON.parse(
      fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    ) as { dependencies: Record<string, string> };

    const shipped = Object.keys(manifest.dependencies)
      .filter((dep) => dep.startsWith("@suss/framework-"))
      .map((dep) => dep.slice("@suss/framework-".length))
      .sort();

    // The dynamic fallback would load a pack missing from the record, so ask
    // the record itself.
    expect(shipped.filter((name) => name in BUILTIN_FRAMEWORKS)).toEqual(
      shipped,
    );

    const packs = await Promise.all(shipped.map(loadAnyPack));
    for (const pack of packs) {
      expect(pack.name).toBeTruthy();
    }
  });

  it("points every name it takes at a package the CLI depends on", async () => {
    const manifest = JSON.parse(
      fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    ) as { dependencies: Record<string, string> };

    // Every built-in is a subpath of the one package the CLI depends
    // on, so the check is that the subpath resolves rather than that
    // each pack is its own dependency.
    for (const [name, specifier] of Object.entries(BUILTIN_FRAMEWORKS)) {
      expect(
        { name, declared: specifier.startsWith("@suss/packs/") },
        `-f ${name} names ${specifier}`,
      ).toEqual({ name, declared: true });
      expect(() => import.meta.resolve(specifier)).not.toThrow();
    }
    expect("@suss/packs" in manifest.dependencies).toBe(true);

    const packs = await Promise.all(
      Object.keys(BUILTIN_FRAMEWORKS).map(loadAnyPack),
    );
    expect(packs.map((pack) => pack.name).filter(Boolean)).toHaveLength(
      Object.keys(BUILTIN_FRAMEWORKS).length,
    );
  });

  it("lists every pack under the language the pack declares", async () => {
    // languageOfPack takes a pack without a row to be TypeScript, so a
    // missing row would otherwise go unnoticed.
    const listed = (await builtinDeclarations()).flatMap(
      ({ name, declares }) => {
        const language = declaredLanguage(declares);
        return language === undefined || language === languageOfPack(name)
          ? []
          : [`${name} reads ${language}`];
      },
    );
    expect(listed).toEqual([]);
  });
});

describe("a pack that needs something from the project", () => {
  it("declares it, so init does not print a command that fails", async () => {
    // activerecord and sqlalchemy shipped in 0.24.0 refusing to run and
    // declaring nothing, so init sent people to a failing command.
    const refuses: string[] = [];
    const declared: string[] = [];

    for (const { name, declares } of await builtinDeclarations()) {
      const specifier = BUILTIN_FRAMEWORKS[name];
      const module = (await import(specifier)) as {
        default: (options?: unknown) => unknown;
      };
      try {
        module.default();
      } catch {
        refuses.push(name);
      }

      if (declares.configuration?.required === true) {
        declared.push(name);
      }
    }

    expect(refuses.sort()).toEqual(declared.sort());
  });
});

describe("packs for the other two languages", () => {
  it("loads a Python pack through the Python adapter's own resolver", async () => {
    const pack = await resolvePythonPack("fastapi");
    expect(pack.name).toBe("fastapi");
    expect(pack.discovery.length).toBeGreaterThan(0);
  });

  it("hands a Python pack the wrapper modules a stub states", async () => {
    const overlay = await stubOverlayOf([
      {
        package: "myapp.wrappers.restx",
        statements: [{ kind: "re-exports", of: "flask_restx" }],
      },
    ]);
    const pack = await resolvePythonPack("flask-restx", overlay);
    const pattern = pack.discovery[0];
    expect(pattern?.importModule).toContain("myapp.wrappers.restx");
  });

  it("refuses a Python pack in a TypeScript run, and says where it belongs", async () => {
    await expect(resolveFramework("fastapi")).rejects.toThrow(
      /reads Python.*--lang python/s,
    );
  });

  it("refuses a TypeScript pack in a Ruby run", async () => {
    await expect(resolveRubyPack("express")).rejects.toThrow(
      /reads TypeScript/,
    );
  });

  it("hands the rspec pack the spec files an intent directory lists", async () => {
    const listed = ["spec/models/order_spec.rb"];
    const handed = await resolveRubyPack("rspec", undefined, undefined, listed);
    const kept = await resolveRubyPack(
      `rspec=${writeConfig(JSON.stringify({ files: ["spec/own_spec.rb"] }))}`,
      undefined,
      undefined,
      listed,
    );

    expect(handed.tests?.[0]?.cases.files.listed).toEqual(listed);
    expect(kept.tests?.[0]?.cases.files.listed).toEqual(["spec/own_spec.rb"]);
  });

  it("reads a bare pack's default paths against the directory the run reads", async () => {
    const projectRoot = makeTempDir("suss-run-");
    const pack = await resolveRubyPack("rails", undefined, projectRoot);
    const pattern = pack.discovery[0];
    expect(pattern?.type).toBe("controllerActions");
    if (pattern?.type === "controllerActions") {
      expect(pattern.routesFile).toBe(
        path.join(projectRoot, "config/routes.rb"),
      );
      expect(pattern.root).toBe(path.join(projectRoot, "app"));
    }
  });

  it("reads a configured pack's paths against its config file, not the run directory", async () => {
    const projectRoot = makeTempDir("suss-run-");
    const file = writeConfig(JSON.stringify({ routesFile: "routes.rb" }));
    const pack = await resolveRubyPack(`rails=${file}`, undefined, projectRoot);
    const pattern = pack.discovery[0];
    if (pattern?.type === "controllerActions") {
      expect(pattern.routesFile).toBe(
        path.join(path.dirname(file), "routes.rb"),
      );
    }
  });

  it("does not hand the run directory to a pack that never declared it", async () => {
    const projectRoot = makeTempDir("suss-run-");
    await expect(
      resolvePythonPack("fastapi", undefined, projectRoot),
    ).resolves.toBeDefined();
  });

  it("refuses a key the pack does not take, by name", async () => {
    const file = writeConfig(
      JSON.stringify({
        registrationHelpes: [{ helperName: "mountHealth" }],
        nonsense: 42,
      }),
    );
    await expect(resolveFramework(`hono=${file}`)).rejects.toThrow(
      /"registrationHelpes", "nonsense" are not options this pack takes/,
    );
  });

  it("names the config file and what the pack does take, leaving out the stub-only keys", async () => {
    const file = writeConfig(JSON.stringify({ nonsense: 42 }));
    const failure = resolveFramework(`nestjs-microservices=${file}`);
    await expect(failure).rejects.toThrow(file);
    await expect(failure).rejects.toThrow(
      /The nestjs-microservices pack takes: transport\./,
    );
  });

  it("says a pack takes nothing from a config file when every option it has is stub-only", async () => {
    const file = writeConfig(JSON.stringify({ nonsense: 42 }));
    await expect(resolveFramework(`nestjs-rest=${file}`)).rejects.toThrow(
      /The nestjs-rest pack does not take any option from a config file\./,
    );
  });

  it("refuses a storage system the checker could not pair, and says which are allowed", async () => {
    const file = writeConfig(JSON.stringify({ storageSystem: "postgres" }));
    await expect(resolveFramework(`prisma=${file}`)).rejects.toThrow(
      /storageSystem has to be one of "postgresql", "mysql", "sqlite"/,
    );
  });

  it("takes a config every key of which the pack declares", async () => {
    const file = writeConfig(
      JSON.stringify({ storageSystem: "mysql", scope: "reporting" }),
    );
    const pack = await resolveFramework(`prisma=${file}`);
    expect(pack.name).toBe("prisma");
  });

  it("refuses an option a dependency stub states, and says where it goes", async () => {
    const file = writeConfig(
      JSON.stringify({ classDecorators: ["ApiController"] }),
    );
    const failure = resolveFramework(`nestjs-rest=${file}`);
    await expect(failure).rejects.toThrow(
      /The classDecorators option describes a dependency/,
    );
    await expect(failure).rejects.toThrow(/suss infer stub <package>/);
  });

  it("tells apart a stub-only option and a key no pack declares", async () => {
    const file = writeConfig(
      JSON.stringify({ classDecorators: [], nonsense: 42 }),
    );
    const failure = resolveFramework(`nestjs-microservices=${file}`);
    await expect(failure).rejects.toThrow(
      /The classDecorators option describes a dependency/,
    );
    await expect(failure).rejects.toThrow(
      /"nonsense" is not an option this pack takes/,
    );
  });

  /** What a run writes to stderr while resolving a pack. */
  const warningsWhileResolving = async (spec: string): Promise<string> => {
    const written: string[] = [];
    const original = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string) => {
      written.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
    try {
      await resolveFramework(spec);
    } finally {
      process.stderr.write = original;
    }
    return written.join("");
  };

  // These three describe the project's own code, which suss now reads
  // itself, so they are read past with a warning rather than refused
  // like the nine that state a dependency fact.
  it("warns and keeps going when a config still describes a helper", async () => {
    const helper = writeConfig(
      JSON.stringify({
        registrationHelpers: [
          {
            helperName: "registerCrud",
            registrations: [
              { method: "GET", pathTemplate: "/{1}", handlerArg: "{2}.list" },
            ],
          },
        ],
      }),
    );

    const said = await warningsWhileResolving(`express=${helper}`);

    expect(said).toContain("ignores registrationHelpers");
    expect(said).toContain("reads the helper itself");
    expect(said).toContain("Delete it from your config");
    expect(said).not.toContain("suss infer stub");
  });

  it("warns and keeps going when a config still sets subjectFactories", async () => {
    const file = writeConfig(
      JSON.stringify({ subjectFactories: [{ property: "subject" }] }),
    );

    const said = await warningsWhileResolving(`aws-lambda=${file}`);

    expect(said).toContain("ignores subjectFactories");
    expect(said).toContain("SAM template's event source");
    expect(said).toContain("Delete it from your config");
    // A retired option describes the project's own code, so nothing
    // here should send somebody off to write a dependency stub.
    expect(said).not.toContain("suss infer stub");
  });

  it("still hands a pack an option a stub states", async () => {
    const overlay = await stubOverlayOf([
      {
        package: "@acme/ledger-native",
        statements: [
          {
            kind: "composes-decorator",
            export: "ApiController",
            composes: { module: "@nestjs/common", name: "Controller" },
          },
        ],
      },
    ]);
    const plain = await resolveFramework("nestjs-rest");
    const stubbed = await resolveFramework("nestjs-rest", overlay);

    expect(stubbed.version).not.toBe(plain.version);
    expect(JSON.stringify(stubbed.discovery)).toContain("ApiController");
  });

  it("leaves a pack that declares no options alone", async () => {
    const file = writeConfig(JSON.stringify({ whateverItLikes: 1 }));
    const pack = await resolveFramework(`react=${file}`);
    expect(pack.name).toBe("react");
  });

  it("says what a pack needs when its required config is missing", async () => {
    await expect(resolveRubyPack("graphql-ruby")).rejects.toThrow(
      /needs `root`[\s\S]*-f graphql-ruby=<config.json>/,
    );
  });

  it("loads a Ruby pack once its config supplies the directory", async () => {
    const file = writeConfig(JSON.stringify({ root: "app/graphql" }));
    const pack = await resolveRubyPack(`graphql-ruby=${file}`);
    expect(pack.name).toBe("graphql-ruby");
  });
});

describe("languageOfRun", () => {
  it("takes the language the caller stated", () => {
    expect(languageOfRun({ lang: "ruby", frameworks: ["graphql-ruby"] })).toBe(
      "ruby",
    );
  });

  it("takes the language of the packs when they agree", () => {
    expect(languageOfRun({ frameworks: ["fastapi", "flask-restx"] })).toBe(
      "python",
    );
  });

  it("reads a directory of Python source as Python", () => {
    expect(languageOfRun({ dir: pythonFixture, frameworks: ["fastapi"] })).toBe(
      "python",
    );
  });

  it("a tsconfig settles it whatever else is around", () => {
    expect(
      languageOfRun({
        tsconfig: "tsconfig.json",
        frameworks: ["express"],
      }),
    ).toBe("typescript");
  });

  it("says so when it cannot tell", () => {
    const empty = makeTempDir("suss-nolang-");
    expect(() =>
      languageOfRun({ dir: empty, frameworks: ["express"] }),
    ).toThrow(/could not tell what language/);
  });
});

describe("extract over a Python project", () => {
  it("reads every route the fixture declares, through the CLI", async () => {
    // The wrapper module the routes import is a fact about a dependency,
    // so the project states it in a stub rather than in pack config.
    const project = path.join(makeTempDir("suss-python-"), "project");
    fs.cpSync(pythonFixture, project, { recursive: true });
    fs.mkdirSync(path.join(project, "suss", "stubs"), { recursive: true });
    fs.writeFileSync(
      path.join(project, "suss", "stubs", "restx-wrapper.yaml"),
      "package: myapp.wrappers.restx\nstatements:\n  - kind: re-exports\n    of: flask_restx\n",
    );
    const out = path.join(project, "summaries.json");

    const summaries = await extract({
      dir: project,
      frameworks: ["fastapi", "flask-restx"],
      output: out,
    });

    expect(summaries.map((s) => s.identity.name).sort()).toEqual(
      [
        "TodoList.get",
        "TodoList.post",
        "TodoItem.get",
        "OrderDetail.get",
        "OrderDetail.delete",
        "UserList.get",
        "BehaviorList.get",
        "BehaviorDetail.get",
        "InvoiceList.get",
        "InvoiceDetail.get",
        "ReportDetail.get",
        "ExportDetail.get",
        "read_item",
        "create_item",
      ].sort(),
    );
    expect(summaries.every((s) => !path.isAbsolute(s.location.file))).toBe(
      true,
    );
  });
});

describe("extract over a project with a repository checked out inside it", () => {
  function projectWithVendoredRepository(): { root: string; vendored: string } {
    const root = makeTempDir("suss-vendored-");
    fs.cpSync(path.join(pythonFixture, "myapp"), path.join(root, "myapp"), {
      recursive: true,
    });

    const vendored = path.join(root, "vendor", "someone-elses-service");
    fs.mkdirSync(vendored, { recursive: true });
    fs.writeFileSync(
      path.join(vendored, ".git"),
      "gitdir: ../../.git/modules\n",
    );
    fs.cpSync(path.join(pythonFixture, "myapp"), path.join(vendored, "myapp"), {
      recursive: true,
    });
    return { root, vendored };
  }

  it("leaves a vendored repository's routes to that repository", async () => {
    const { root } = projectWithVendoredRepository();

    const summaries = await extract({
      dir: root,
      frameworks: ["fastapi"],
      output: path.join(root, "summaries.json"),
    });

    expect(summaries.length).toBeGreaterThan(0);
    expect(summaries.some((s) => s.location.file.includes("vendor"))).toBe(
      false,
    );
  });

  it("reads a submodule the project's own .gitmodules names", async () => {
    const { root } = projectWithVendoredRepository();
    fs.writeFileSync(
      path.join(root, ".gitmodules"),
      '[submodule "vendor/someone-elses-service"]\n\tpath = vendor/someone-elses-service\n',
    );

    const summaries = await extract({
      dir: root,
      frameworks: ["fastapi"],
      output: path.join(root, "summaries.json"),
    });

    expect(summaries.some((s) => s.location.file.includes("vendor"))).toBe(
      true,
    );
  });

  it("marks a route in a package's top test folder as test code", async () => {
    const root = makeTempDir("suss-package-tests-");
    const route = (name: string): string =>
      [
        "from fastapi import FastAPI",
        "",
        "app = FastAPI()",
        "",
        `@app.get("/${name}")`,
        `def ${name}():`,
        "    return []",
        "",
      ].join("\n");
    for (const [file, source] of Object.entries({
      "services/api/pyproject.toml": "",
      "services/api/app/main.py": route("orders"),
      "services/api/tests/fake_server.py": route("refunds"),
    })) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), source);
    }

    const summaries = await extract({
      dir: root,
      frameworks: ["fastapi"],
      noCache: true,
    });

    const marks = Object.fromEntries(
      summaries.map((s) => [s.location.file, s.location.inTests]),
    );
    expect(marks).toEqual({
      "services/api/app/main.py": undefined,
      "services/api/tests/fake_server.py": true,
    });
  });
});

describe("extract over a Ruby project", () => {
  it("reads every field the fixture declares, through the CLI", async () => {
    const out = path.join(makeTempDir("suss-ruby-"), "summaries.json");
    const config = writeConfig(
      JSON.stringify({ root: path.join(rubyFixture, "app", "graphql") }),
    );

    const summaries = await extract({
      dir: rubyFixture,
      frameworks: [`graphql-ruby=${config}`],
      output: out,
    });

    expect(
      summaries
        .filter((s) => s.kind !== "library")
        .map((s) => s.identity.name)
        .sort(),
    ).toEqual(
      [
        "Campaign.id",
        "Campaign.name",
        "Campaign.budget",
        "Organizer.id",
        "Organizer.email",
        "Organizer.displayName",
        "Organizer.phone",
        "Organizer.status",
        "Organizer.campaigns",
        "Query.campaign",
        "Mutation.campaignUpdate",
      ].sort(),
    );
  });
});

describe("extract over a TypeScript project with a tsconfig, given --files", () => {
  const fixtureDir = path.join(repoRoot, "fixtures", "ts-rest");

  function tsconfigCovering(includeDir: string): string {
    const dir = makeTempDir("suss-tsfiles-");
    fs.writeFileSync(
      path.join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ESNext",
          module: "ESNext",
          moduleResolution: "Bundler",
          strict: true,
          skipLibCheck: true,
          noEmit: true,
        },
        include: [path.join(includeDir, "**/*.ts")],
      }),
    );
    return path.join(dir, "tsconfig.json");
  }

  it("reads the named file instead of finding none, the way --dir alone does", async () => {
    const summaries = await extract({
      tsconfig: tsconfigCovering(fixtureDir),
      frameworks: ["ts-rest"],
      files: [path.join(fixtureDir, "handlers.ts")],
      allowEmpty: true,
    });

    expect(summaries.map((s) => s.identity.name).sort()).toEqual([
      "createUser",
      "getUser",
    ]);
  });

  it("still reads the named file when the tsconfig's include does not cover it", async () => {
    const emptyDir = makeTempDir("suss-tsfiles-empty-");
    fs.writeFileSync(path.join(emptyDir, "thing.ts"), "export const x = 1;\n");

    const summaries = await extract({
      tsconfig: tsconfigCovering(emptyDir),
      frameworks: ["ts-rest"],
      files: [path.join(fixtureDir, "handlers.ts")],
      allowEmpty: true,
    });

    expect(summaries.map((s) => s.identity.name).sort()).toEqual([
      "createUser",
      "getUser",
    ]);
  });

  it("prints the template's functions it can't find, and with named files only the ones those should have", async () => {
    const dir = makeTempDir("suss-tsfiles-lambda-");
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(
      path.join(dir, "template.yaml"),
      [
        "Resources:",
        ...["a.handler", "a.gone", "b.handler"].map(
          (handler, index) =>
            `  Fn${index}: { Type: "AWS::Serverless::Function", Properties: { Runtime: nodejs20.x, Handler: src/${handler} } }`,
        ),
        "",
      ].join("\n"),
    );
    fs.writeFileSync(
      path.join(dir, "src", "a.ts"),
      "export const handler = async () => ({ statusCode: 200 });\n",
    );
    const tsconfig = tsconfigCovering(path.join(dir, "src"));
    const printed: string[] = [];
    const stderr = vi
      .spyOn(process.stderr, "write")
      .mockImplementation((text) => {
        printed.push(String(text));
        return true;
      });
    const notFoundBy = async (files?: string[]): Promise<string[]> => {
      printed.length = 0;
      await extract({
        tsconfig,
        frameworks: ["aws-lambda"],
        ...(files === undefined ? {} : { files }),
      });
      return [...printed.join("").matchAll(/the function (\S+),/g)].map(
        (one) => one[1] ?? "",
      );
    };

    try {
      // The second run reads the stored summaries.
      expect(await notFoundBy()).toEqual(["src/a.gone", "src/b.handler"]);
      expect(await notFoundBy()).toEqual(["src/a.gone", "src/b.handler"]);
      expect(await notFoundBy([path.join(dir, "src", "a.ts")])).toEqual([
        "src/a.gone",
      ]);
    } finally {
      stderr.mockRestore();
    }
  });

  it("gives the named files the same summaries a full walk gives them, for a pack with no template and one with no discovery", async () => {
    const dir = makeTempDir("suss-tsfiles-reach-");
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(
      path.join(dir, "src", "dao.ts"),
      [
        'import { Pool } from "pg";',
        "const pool = new Pool();",
        "export class Dao {",
        "  async byId(id: string) {",
        '    return pool.query("SELECT id FROM dim_account WHERE id = $1", [id]);',
        "  }",
        "}",
        "",
      ].join("\n"),
    );
    fs.writeFileSync(
      path.join(dir, "src", "handler.ts"),
      [
        'import type { SQSEvent } from "aws-lambda";',
        'import { Dao } from "./dao";',
        "",
        "export const handler = async (event: SQSEvent) => {",
        "  const dao = new Dao();",
        "  await dao.byId(event.Records[0].body);",
        "};",
        "",
      ].join("\n"),
    );
    const tsconfig = tsconfigCovering(path.join(dir, "src"));

    const fromFullWalk = await extract({
      tsconfig,
      frameworks: ["aws-lambda", "pg"],
      allowEmpty: true,
    });
    const fromNamedFiles = await extract({
      tsconfig,
      frameworks: ["aws-lambda", "pg"],
      files: [
        path.join(dir, "src", "handler.ts"),
        path.join(dir, "src", "dao.ts"),
      ],
      allowEmpty: true,
    });

    const shapeOf = (summaries: BehavioralSummary[]) =>
      summaries
        .map((s) => [s.identity.name, s.identity.boundaryBinding?.recognition])
        .sort();

    expect(fromFullWalk.length).toBeGreaterThan(0);
    expect(shapeOf(fromNamedFiles)).toEqual(shapeOf(fromFullWalk));
  });
});

describe("extract --dir under a tsconfig that covers the whole repository", () => {
  function handlerReading(table: string): string {
    return [
      'import type { SQSEvent } from "aws-lambda";',
      'import { Pool } from "pg";',
      "const pool = new Pool();",
      "export const handler = async (event: SQSEvent) => {",
      `  await pool.query("SELECT id FROM ${table} WHERE id = $1", [event.Records[0].body]);`,
      "};",
      "",
    ].join("\n");
  }

  function twoPackagesUnderOneTsconfig(): string {
    const root = makeTempDir("suss-walk-under-");
    fs.writeFileSync(
      path.join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { target: "ESNext", module: "ESNext", noEmit: true },
      }),
    );
    for (const [name, table] of [
      ["orders", "orders"],
      ["billing", "dim_account"],
    ]) {
      fs.mkdirSync(path.join(root, "packages", name), { recursive: true });
      fs.writeFileSync(
        path.join(root, "packages", name, "handler.ts"),
        handlerReading(table),
      );
    }
    return root;
  }

  function filesOf(summaries: BehavioralSummary[]): string[] {
    return [...new Set(summaries.map((s) => s.location.file))];
  }

  it("walks only the directory it was pointed at", async () => {
    const root = twoPackagesUnderOneTsconfig();

    const summaries = await extract({
      dir: path.join(root, "packages", "orders"),
      frameworks: ["aws-lambda", "pg"],
      noCache: true,
      allowEmpty: true,
    });

    expect(filesOf(summaries)).toEqual([
      path.join("packages", "orders", "handler.ts"),
    ]);
  });

  it("walks only the directory --dir names when -p names the tsconfig", async () => {
    const root = twoPackagesUnderOneTsconfig();

    const summaries = await extract({
      tsconfig: path.join(root, "tsconfig.json"),
      dir: path.join(root, "packages", "orders"),
      frameworks: ["aws-lambda", "pg"],
      noCache: true,
      allowEmpty: true,
    });

    expect(filesOf(summaries)).toEqual([
      path.join("packages", "orders", "handler.ts"),
    ]);
  });

  it("walks every file when --dir is above the tsconfig -p names", async () => {
    const root = twoPackagesUnderOneTsconfig();

    expect(
      resolveSource({
        tsconfig: path.join(root, "tsconfig.json"),
        dir: path.dirname(root),
      }),
    ).toEqual({
      kind: "tsconfig",
      path: path.join(root, "tsconfig.json"),
      root,
    });
  });
});

describe("the note a run writes beside its summaries", () => {
  function projectMissingItsSubmodule(): string {
    const root = makeTempDir("suss-missing-sub-");
    fs.cpSync(path.join(pythonFixture, "myapp"), path.join(root, "myapp"), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(root, ".gitmodules"),
      '[submodule "libs/framework"]\n\tpath = libs/framework\n',
    );
    fs.mkdirSync(path.join(root, "libs", "framework"), { recursive: true });
    return root;
  }

  it("says a Python run was incomplete when a submodule is not checked out", async () => {
    const root = projectMissingItsSubmodule();
    const out = path.join(root, "summaries.json");

    await extract({ dir: root, frameworks: ["fastapi"], output: out });

    expect(
      partsBeside(out, "submoduleNotCheckedOut").map(
        ({ directory, sides }) => ({ directory, read: sides.length > 0 }),
      ),
    ).toEqual([{ directory: "libs/framework", read: true }]);
  });

  it("covers nothing with a submodule the read doesn't look in", async () => {
    const root = projectMissingItsSubmodule();
    fs.writeFileSync(
      path.join(root, ".gitmodules"),
      '[submodule "libs/framework"]\n\tpath = libs/framework\n[submodule ".github/actions/shared"]\n\tpath = .github/actions/shared\n',
    );
    fs.mkdirSync(path.join(root, ".github", "actions", "shared"), {
      recursive: true,
    });
    const out = path.join(root, "summaries.json");

    await extract({ dir: root, frameworks: ["fastapi"], output: out });

    expect(
      partsBeside(out, "submoduleNotCheckedOut").map(
        ({ directory, sides }) => ({ directory, read: sides.length > 0 }),
      ),
    ).toEqual([
      { directory: "libs/framework", read: true },
      { directory: ".github/actions/shared", read: false },
    ]);
  });

  it("takes the note away once the submodule is there", async () => {
    const root = projectMissingItsSubmodule();
    const out = path.join(root, "summaries.json");
    await extract({ dir: root, frameworks: ["fastapi"], output: out });
    expect(fs.existsSync(incompletenessPathFor(out))).toBe(true);

    fs.writeFileSync(
      path.join(root, "libs", "framework", "api.py"),
      "def route(path): ...\n",
    );
    await extract({ dir: root, frameworks: ["fastapi"], output: out });

    expect(fs.existsSync(incompletenessPathFor(out))).toBe(false);
  });
});

describe("a pack config naming a directory", () => {
  it("reads a relative directory from the config file, not from wherever the command runs", async () => {
    const project = makeTempDir("suss-relative-");
    fs.cpSync(path.join(rubyFixture, "app"), path.join(project, "app"), {
      recursive: true,
    });
    const config = path.join(project, "suss.graphql-ruby.json");
    fs.writeFileSync(config, JSON.stringify({ root: "app/graphql" }));

    // Run from the repository root, so the relative path resolves only if
    // it is read from the config file.
    expect(process.cwd()).not.toBe(project);
    const summaries = await extract({
      dir: project,
      frameworks: [`graphql-ruby=${config}`],
      output: path.join(project, "summaries.json"),
    });

    const campaign = summaries.find(
      (s) => s.identity.name === "Query.campaign",
    );
    expect(campaign?.metadata?.graphql).toMatchObject({
      declaredContract: { returnType: { type: "ref", name: "Campaign" } },
    });
  });
});

describe("formatEmptyLanguageRun", () => {
  it("separates finding no files from finding no boundaries", () => {
    expect(formatEmptyLanguageRun("python", 0, ["fastapi"])).toContain(
      "didn't find any Python files",
    );
    const read = formatEmptyLanguageRun("ruby", 12, ["graphql-ruby"]);
    expect(read).toContain("read 12 Ruby files");
    expect(read).toContain("graphql-ruby");
  });

  it("points a recognizer-only run at a discovery pack", () => {
    const output = formatEmptyLanguageRun("python", 8, ["sqlalchemy"], true);
    expect(output).toContain("There is no discovery pack loaded");
    expect(output).toContain("suss extract -f fastapi -f sqlalchemy");
  });
});

describe("extract, on a project with no boundaries", () => {
  it("returns nothing and fails the run by default", async () => {
    const dir = makeTempDir("suss-empty-");
    fs.writeFileSync(path.join(dir, "thing.ts"), "export const x = 1;\n");
    const out = path.join(dir, "summaries.json");
    const previous = process.exitCode;

    const summaries = await extract({
      dir,
      frameworks: ["express"],
      output: out,
    });

    expect(summaries).toEqual([]);
    expect(process.exitCode).toBe(1);
    process.exitCode = previous;
  });

  it("stays green when --allow-empty opts out", async () => {
    const dir = makeTempDir("suss-empty-");
    fs.writeFileSync(path.join(dir, "thing.ts"), "export const x = 1;\n");
    const out = path.join(dir, "summaries.json");
    const previous = process.exitCode;

    const summaries = await extract({
      dir,
      frameworks: ["express"],
      output: out,
      allowEmpty: true,
    });

    expect(summaries).toEqual([]);
    expect(process.exitCode).toBe(previous);
    process.exitCode = previous;
  });
});

describe("parseFrameworkSpec", () => {
  it("reads a bare pack name", () => {
    expect(parseFrameworkSpec("aws-sqs")).toEqual({ name: "aws-sqs" });
  });

  it("reads the config file the spec names, and says which file it was", () => {
    const file = writeConfig(JSON.stringify({ producers: [] }));
    expect(parseFrameworkSpec(`aws-sqs=${file}`)).toEqual({
      name: "aws-sqs",
      options: { producers: [] },
      configFile: file,
    });
  });

  it("says where it looked when the config is missing", () => {
    expect(() => parseFrameworkSpec("aws-sqs=./nowhere.json")).toThrow(
      /No pack config at/,
    );
  });

  it("says so when the config is not JSON", () => {
    const file = writeConfig("producers: []");
    expect(() => parseFrameworkSpec(`aws-sqs=${file}`)).toThrow(/is not JSON/);
  });

  it("reads a config written in the spec", () => {
    expect(
      parseFrameworkSpec('activerecord={"storageSystem":"postgresql"}'),
    ).toEqual({
      name: "activerecord",
      options: { storageSystem: "postgresql" },
    });
  });

  it("says so when a config written in the spec is not JSON", () => {
    expect(() => parseFrameworkSpec("activerecord={storageSystem}")).toThrow(
      /given with -f activerecord is not JSON/,
    );
  });
});

describe("packSpecFrom", () => {
  it("leaves a config written in the spec as it is", () => {
    const spec = 'rails={"root":"app"}';
    expect(packSpecFrom("/project", spec)).toBe(spec);
  });

  it("resolves a relative config path against the directory it is given", () => {
    expect(packSpecFrom("/project", "aws-sqs=suss/sqs.json")).toBe(
      `aws-sqs=${path.resolve("/project", "suss/sqs.json")}`,
    );
  });

  it("leaves an absolute config path and a bare pack name as they are", () => {
    const absolute = path.resolve("/elsewhere/sqs.json");
    expect(packSpecFrom("/project", `aws-sqs=${absolute}`)).toBe(
      `aws-sqs=${absolute}`,
    );
    expect(packSpecFrom("/project", "aws-sqs")).toBe("aws-sqs");
  });
});

describe("formatCacheDiagnostic", () => {
  it("renders a hit", () => {
    const out = formatCacheDiagnostic({ kind: "hit" });
    expect(out).toContain("hit");
  });

  it("renders a miss with no manifest", () => {
    const out = formatCacheDiagnostic({
      kind: "miss",
      missReason: "no-manifest",
    });
    expect(out).toContain("miss");
    expect(out).toContain("no-manifest");
  });

  it("renders a miss on a changed file", () => {
    const diag: CacheDiagnostic = {
      kind: "miss",
      missReason: "files-changed",
    };
    expect(formatCacheDiagnostic(diag)).toContain("files-changed");
  });

  it("names the reason a key that moved missed", () => {
    const out = formatCacheDiagnostic({
      kind: "miss",
      missReason: "key-changed",
    });
    expect(out).toContain("key-changed");
  });
});

describe("relativizeSummaryPaths", () => {
  it("rewrites the unit's file, module imports, and the render tree", () => {
    const summary = {
      location: { file: "/repo/src/page.tsx", range: { start: 1, end: 2 } },
      transitions: [
        {
          output: {
            type: "render",
            component: "Page",
            root: {
              type: "element",
              tag: "Avatar",
              target: { file: "/repo/src/avatar.tsx", name: "Avatar" },
              children: [],
            },
          },
        },
        { output: { type: "return" } },
      ],
      identity: {
        name: "createOrder",
        exportPath: ["createOrder"],
        boundaryBinding: {
          transport: "http",
          semantics: {
            name: "function-call",
            module: "/repo/src/actions.ts",
            exportName: "createOrder",
          },
          recognition: "nextjs",
        },
      },
      metadata: { moduleImports: ["/repo/src/avatar.tsx"] },
    } as unknown as BehavioralSummary;

    relativizeSummaryPaths(summary, "/repo");

    expect(summary.location.file).toBe("src/page.tsx");
    expect(
      summary.identity.boundaryBinding?.semantics.name === "function-call"
        ? summary.identity.boundaryBinding.semantics.module
        : undefined,
    ).toBe("src/actions.ts");
    expect(summary.metadata?.moduleImports).toEqual(["src/avatar.tsx"]);
    const rendered = summary.transitions[0].output;
    expect(
      rendered.type === "render" && rendered.root?.type === "element"
        ? rendered.root.target?.file
        : undefined,
    ).toBe("src/avatar.tsx");
  });

  it("rewrites the file of the class a call in a test was sent to", () => {
    const summary = {
      location: {
        file: "/repo/spec/account_spec.rb",
        range: { start: 1, end: 2 },
      },
      transitions: [
        {
          output: { type: "return" },
          effects: [
            {
              type: "invocation",
              callee: "account.reviewed?",
              args: [],
              async: false,
              receiverClass: {
                file: "/repo/app/models/account.rb",
                name: "Account",
              },
            },
          ],
        },
      ],
      identity: { name: "reviews", exportPath: [], boundaryBinding: null },
    } as unknown as BehavioralSummary;

    relativizeSummaryPaths(summary, "/repo");

    const [effect] = summary.transitions[0].effects;
    expect(effect.type === "invocation" ? effect.receiverClass : null).toEqual({
      file: "app/models/account.rb",
      name: "Account",
    });
  });

  it("rewrites the file each wrapper around the unit is declared in", () => {
    const summary = {
      location: { file: "/repo/src/app.ts", range: { start: 1, end: 2 } },
      transitions: [],
      identity: { name: "get", exportPath: [], boundaryBinding: null },
      metadata: {
        wrappers: {
          applied: [
            {
              file: "/repo/src/requireCaller.ts",
              name: "requireCaller",
              scope: "/v1/*",
            },
          ],
        },
      },
    } as unknown as BehavioralSummary;

    relativizeSummaryPaths(summary, "/repo");

    expect(summary.metadata?.wrappers).toEqual({
      applied: [
        { file: "src/requireCaller.ts", name: "requireCaller", scope: "/v1/*" },
      ],
    });
  });

  it("keeps what becomes of the unit's rejections beside its wrappers", () => {
    const rejections = {
      reachHandlers: "maybe",
      reason: "this async function is passed through send",
    };
    const summary = {
      location: { file: "/repo/src/app.ts", range: { start: 1, end: 2 } },
      transitions: [],
      identity: { name: "get", exportPath: [], boundaryBinding: null },
      metadata: {
        wrappers: {
          applied: [{ file: "/repo/src/bodyParser.ts", name: "bodyParser" }],
          rejections,
        },
      },
    } as unknown as BehavioralSummary;

    relativizeSummaryPaths(summary, "/repo");

    expect(summary.metadata?.wrappers).toEqual({
      applied: [{ file: "src/bodyParser.ts", name: "bodyParser" }],
      rejections,
    });
  });

  it("rewrites the file on an outcome a wrapper contributed", () => {
    const summary = {
      location: { file: "/repo/src/app.ts", range: { start: 1, end: 2 } },
      transitions: [
        {
          output: { type: "return" },
          metadata: {
            wrappers: {
              from: {
                file: "/repo/src/requireCaller.ts",
                name: "requireCaller",
              },
            },
          },
        },
      ],
      identity: { name: "get", exportPath: [], boundaryBinding: null },
    } as unknown as BehavioralSummary;

    relativizeSummaryPaths(summary, "/repo");

    expect(summary.transitions[0].metadata?.wrappers).toEqual({
      from: { file: "src/requireCaller.ts", name: "requireCaller" },
    });
  });

  it("keeps the mark on an outcome an error handler may not catch when it rewrites the file", () => {
    const summary = {
      location: { file: "/repo/app/a.rb", range: { start: 1, end: 2 } },
      transitions: [
        {
          output: { type: "return" },
          metadata: {
            wrappers: {
              from: {
                file: "/repo/app/base.rb",
                name: "refuse",
                onThrow: true,
              },
              catchUncertain: true,
            },
          },
        },
      ],
      identity: { name: "show", exportPath: [], boundaryBinding: null },
    } as unknown as BehavioralSummary;

    relativizeSummaryPaths(summary, "/repo");

    expect(summary.transitions[0].metadata?.wrappers).toEqual({
      from: { file: "app/base.rb", name: "refuse", onThrow: true },
      catchUncertain: true,
    });
  });

  it("rewrites the declaring file on every ref shape, wherever it sits", () => {
    const ref = (from: string) => ({ type: "ref", name: "User", from });
    const summary = {
      location: { file: "/repo/src/app.ts", range: { start: 1, end: 2 } },
      inputs: [
        {
          type: "parameter",
          name: "user",
          position: 0,
          role: null,
          shape: ref("/repo/src/models.ts"),
        },
      ],
      transitions: [
        {
          output: {
            type: "return",
            value: {
              type: "record",
              properties: {
                users: { type: "array", element: ref("/repo/src/models.ts") },
              },
            },
          },
          effects: [{ kind: "emit", payload: ref("/repo/src/models.ts") }],
        },
      ],
      identity: { name: "get", exportPath: [], boundaryBinding: null },
      definitions: {
        "User@1": ref("/repo/src/models.ts"),
        "Node@2": { type: "ref", name: "Node" },
      },
      metadata: { returnType: ref("/repo/src/models.ts") },
    } as unknown as BehavioralSummary;

    relativizeSummaryPaths(summary, "/repo");

    expect(JSON.stringify(summary)).not.toContain("/repo/");
    const input = summary.inputs[0];
    expect(input.type === "parameter" ? input.shape : undefined).toEqual(
      ref("src/models.ts"),
    );
    expect(summary.definitions).toEqual({
      "User@1": ref("src/models.ts"),
      "Node@2": { type: "ref", name: "Node" },
    });
    expect(summary.metadata?.returnType).toEqual(ref("src/models.ts"));
  });
});

describe("relativizeRenderTargets", () => {
  it("rewrites every target in the tree, conditionals included", () => {
    const root: RenderNode = {
      type: "element",
      tag: "div",
      children: [
        {
          type: "element",
          tag: "Avatar",
          target: { file: "/repo/src/avatar.tsx", name: "Avatar" },
          children: [],
        },
        {
          type: "conditional",
          condition: "ok",
          whenTrue: {
            type: "element",
            tag: "Badge",
            target: { file: "/repo/src/badge.tsx", name: "Badge" },
            children: [],
          },
          whenFalse: null,
        },
        { type: "text", value: "hi" },
      ],
    };

    relativizeRenderTargets(root, "/repo");

    const [avatar, conditional] = root.type === "element" ? root.children : [];
    expect(avatar?.type === "element" ? avatar.target?.file : undefined).toBe(
      "src/avatar.tsx",
    );
    expect(
      conditional?.type === "conditional" &&
        conditional.whenTrue.type === "element"
        ? conditional.whenTrue.target?.file
        : undefined,
    ).toBe("src/badge.tsx");
  });

  it("rewrites a target once when two transitions share its subtree", () => {
    const shared: RenderNode = {
      type: "element",
      tag: "Avatar",
      target: { file: "/repo/apps/web/src/avatar.tsx", name: "Avatar" },
      children: [],
    };
    const summary = {
      location: {
        file: "/repo/apps/web/src/page.tsx",
        range: { start: 1, end: 2 },
      },
      transitions: [
        { output: { type: "render", component: "Page", root: shared } },
        { output: { type: "render", component: "Page", root: shared } },
      ],
      identity: { name: "Page", exportPath: ["Page"], boundaryBinding: null },
    } as unknown as BehavioralSummary;

    relativizeSummaryPaths(summary, "/repo/apps/web");

    expect(shared.type === "element" ? shared.target?.file : undefined).toBe(
      "src/avatar.tsx",
    );
  });
});

describe("what a run writes", () => {
  it("reads back as summaries, so check and inspect take it", async () => {
    // 0.24.0 wrote `scheduled-callback` units the schema did not allow,
    // and check refused the whole file a suss run had produced.
    const project = path.join(makeTempDir("suss-readback-"), "project");
    fs.cpSync(path.join(repoRoot, "fixtures", "react"), project, {
      recursive: true,
    });
    const out = path.join(project, "summaries.json");

    await extract({
      dir: project,
      frameworks: ["react", "fetch", "node"],
      output: out,
    });

    const written = JSON.parse(fs.readFileSync(out, "utf8")) as unknown;
    const result = safeParseSummaries(written);
    const kinds = new Set(
      (result.success ? result.data : []).map((summary) => summary.kind),
    );

    expect(result.success ? [] : result.error.issues.slice(0, 3)).toEqual([]);
    expect(kinds.has("scheduled-callback")).toBe(true);
  });
});
