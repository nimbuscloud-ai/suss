// What a document is called, and why two services' template.yaml have
// to be called two different things.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  defaultProjectRoot,
  documentSourceLabel,
  isSameOrUnder,
  packageAround,
  pathInProject,
  projectNameOf,
} from "./projectPath.js";

const made: string[] = [];

function folder(): string {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-doc-label-")),
  );
  made.push(root);
  return root;
}

function repository(): string {
  const root = folder();
  fs.mkdirSync(path.join(root, ".git"));
  return root;
}

function write(
  root: string,
  relative: string,
  text = "Resources: {}\n",
): string {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

afterEach(() => {
  for (const dir of made.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("documentSourceLabel", () => {
  it("tells two services' template.yaml apart by where each one sits", () => {
    const root = repository();
    const alpha = write(root, "services/alpha/template.yaml");
    const beta = write(root, "services/beta/template.yaml");

    expect(documentSourceLabel("cloudformation", alpha)).toBe(
      "cloudformation:services/alpha/template.yaml",
    );
    expect(documentSourceLabel("cloudformation", beta)).toBe(
      "cloudformation:services/beta/template.yaml",
    );
  });

  it("finds the repository through a linked worktree, whose .git is a file", () => {
    const root = folder();
    fs.writeFileSync(path.join(root, ".git"), "gitdir: /elsewhere\n");
    const file = write(root, "infra/template.yaml");

    expect(documentSourceLabel("cloudformation", file)).toBe(
      "cloudformation:infra/template.yaml",
    );
  });

  it("keeps the URL a spec was fetched from, since the copy on disk is a temp file", () => {
    expect(
      documentSourceLabel(
        "cloudformation",
        "https://example.com/infra/template.yaml",
      ),
    ).toBe("cloudformation:https://example.com/infra/template.yaml");
  });

  it("answers from the nearest repository, so a vendored one speaks for its own files", () => {
    const outer = repository();
    const inner = path.join(outer, "vendor", "widgets");
    fs.mkdirSync(inner, { recursive: true });
    fs.mkdirSync(path.join(inner, ".git"));
    const file = write(outer, "vendor/widgets/infra/template.yaml");

    expect(documentSourceLabel("cloudformation", file)).toBe(
      "cloudformation:infra/template.yaml",
    );
  });

  it("measures from the root it is given, whatever repository the file is in", () => {
    const root = repository();
    const file = write(root, "services/alpha/template.yaml");

    expect(
      documentSourceLabel("serverless", file, path.join(root, "services")),
    ).toBe("serverless:alpha/template.yaml");
  });

  it("measures from the working directory for a file no repository holds", () => {
    const outside = folder();
    const alpha = write(outside, "services/alpha/template.yaml");
    const beta = write(outside, "services/beta/template.yaml");
    const fromHere = (file: string) =>
      `serverless:${path.relative(process.cwd(), file).split(path.sep).join("/")}`;

    expect(documentSourceLabel("serverless", alpha)).toBe(fromHere(alpha));
    expect(documentSourceLabel("serverless", beta)).toBe(fromHere(beta));
    expect(documentSourceLabel("serverless", alpha)).not.toMatch(
      /^serverless:\//,
    );
  });
});

describe("pathInProject", () => {
  it("spells the same file the same way from two checkouts", () => {
    const one = folder();
    const two = path.join(folder(), "deeper", "checkout");

    expect(pathInProject(path.join(one, "src", "a.ts"), one)).toBe("src/a.ts");
    expect(pathInProject(path.join(two, "src", "a.ts"), two)).toBe("src/a.ts");
  });

  it("spells the root itself as a dot", () => {
    const root = folder();

    expect(pathInProject(root, root)).toBe(".");
  });

  it("climbs out of the root rather than writing an absolute path", () => {
    const root = folder();

    expect(pathInProject(path.join(root, "..", "shared", "a.ts"), root)).toBe(
      "../shared/a.ts",
    );
  });
});

describe("isSameOrUnder", () => {
  it("takes a folder and everything below it, and leaves out a sibling with the same prefix", () => {
    expect(isSameOrUnder("apps/api", "apps/api")).toBe(true);
    expect(isSameOrUnder("apps/api/src/a.ts", "apps/api")).toBe(true);
    expect(isSameOrUnder("apps/api-gateway", "apps/api")).toBe(false);
    expect(isSameOrUnder("apps", "apps/api")).toBe(false);
  });

  it("reads a dot as the folder everything else is read from", () => {
    expect(isSameOrUnder("apps/api", ".")).toBe(true);
    expect(isSameOrUnder("../elsewhere", ".")).toBe(false);
  });
});

describe("defaultProjectRoot", () => {
  it("is the repository a file is in", () => {
    const root = repository();
    const file = write(root, "infra/template.yaml");

    expect(defaultProjectRoot(file)).toBe(root);
  });

  it("is the working directory outside every repository", () => {
    const outside = folder();
    const file = write(outside, "infra/template.yaml");

    expect(defaultProjectRoot(file)).toBe(process.cwd());
  });
});

describe("packageAround", () => {
  it("is the package a document is in, with the name its package.json gives", () => {
    const root = repository();
    write(root, "services/a/package.json", '{"name":"svc-a"}');
    const file = write(root, "services/a/docs/openapi.yaml");

    expect(packageAround(file, root)).toEqual({
      folder: "services/a",
      workspace: "svc-a",
    });
  });

  it("has no name for a package of another language", () => {
    const root = repository();
    write(root, "services/b/requirements.txt");
    const file = write(root, "services/b/openapi.yaml");

    expect(packageAround(file, root)).toEqual({ folder: "services/b" });
  });

  it("is null at the top of the repository and in a folder without a package", () => {
    const root = repository();
    write(root, "package.json", '{"name":"shop"}');

    expect(packageAround(write(root, "openapi.yaml"), root)).toBeNull();
    expect(packageAround(write(root, "docs/openapi.yaml"), root)).toBeNull();
  });

  it("measures the top from the repository when the project root is a package", () => {
    const root = repository();
    const project = path.join(root, "services/a");
    write(root, "services/a/package.json", '{"name":"svc-a"}');
    const file = write(root, "services/a/openapi.yaml");

    expect(packageAround(file, project)).toEqual({
      folder: ".",
      workspace: "svc-a",
    });
  });

  it("takes the project root as the top outside a repository", () => {
    const root = folder();
    write(root, "package.json", '{"name":"shop"}');
    write(root, "services/a/package.json", '{"name":"svc-a"}');

    expect(packageAround(write(root, "openapi.yaml"), root)).toBeNull();
    expect(packageAround(write(root, "services/a/openapi.yaml"), root)).toEqual(
      { folder: "services/a", workspace: "svc-a" },
    );
  });
});

describe("projectNameOf", () => {
  it("is the name in the nearest package.json that has one", () => {
    const root = folder();
    fs.writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({ name: "@acme/api" }),
    );
    fs.mkdirSync(path.join(root, "infra", "dist"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "infra", "dist", "package.json"),
      JSON.stringify({ type: "module" }),
    );

    expect(projectNameOf(path.join(root, "infra", "dist"))).toBe("@acme/api");
  });

  it("is the folder's own name when no package.json gives one", () => {
    const root = folder();

    expect(projectNameOf(root)).toBe(path.basename(root));
    expect(projectNameOf(path.parse(root).root)).toBeNull();
  });

  it("is the main checkout's folder in a linked worktree", () => {
    const main = path.join(folder(), "shop");
    const records = path.join(main, ".git", "worktrees", "second");
    fs.mkdirSync(records, { recursive: true });
    fs.writeFileSync(path.join(records, "commondir"), "../..\n");
    const second = folder();
    fs.writeFileSync(path.join(second, ".git"), `gitdir: ${records}\n`);

    expect(projectNameOf(second)).toBe("shop");
    expect(projectNameOf(main)).toBe("shop");
  });

  it("is the folder's own name in a submodule and in a worktree of a bare repository", () => {
    const bare = folder();
    const records = path.join(bare, "worktrees", "second");
    fs.mkdirSync(records, { recursive: true });
    const second = folder();
    fs.writeFileSync(path.join(second, ".git"), `gitdir: ${records}\n`);
    expect(projectNameOf(second)).toBe(path.basename(second));

    fs.writeFileSync(path.join(records, "commondir"), "../..\n");
    expect(projectNameOf(second)).toBe(path.basename(second));
  });

  it("leaves out a package.json above the repository", () => {
    const home = folder();
    fs.writeFileSync(
      path.join(home, "package.json"),
      JSON.stringify({ name: "somebodys-home" }),
    );
    const app = path.join(home, "code", "shop");
    fs.mkdirSync(path.join(app, ".git"), { recursive: true });

    expect(projectNameOf(app)).toBe("shop");
  });
});
