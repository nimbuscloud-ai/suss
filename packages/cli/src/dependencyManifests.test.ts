import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  normalizePythonName,
  readGoDependencies,
  readInstallRequires,
  readPythonDependencies,
  readRubyDependencies,
} from "./dependencyManifests.js";

describe("readPythonDependencies", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-python-deps-"));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function write(relative: string, contents: string): void {
    const file = path.join(dir, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
  }

  function names(): string[] {
    return readPythonDependencies(dir)
      .named.map((dependency) => dependency.name)
      .sort();
  }

  it("reads a plain requirements file", () => {
    write("requirements.txt", "fastapi\nflask-restx\n");
    expect(names()).toEqual(["fastapi", "flask-restx"]);
  });

  it("reads a name out of everything a requirement line can carry", () => {
    write(
      "requirements.txt",
      [
        "# a comment",
        "",
        'flask[async]>=2.0 ; python_version < "3.9"',
        "fastapi==0.110.0",
        "Flask_RESTX~=1.3",
        "--index-url https://example.invalid/simple",
        "pydantic @ https://example.invalid/pydantic.whl",
      ].join("\n"),
    );
    expect(names()).toEqual(["fastapi", "flask", "flask-restx", "pydantic"]);
  });

  it("reads a file whose lines list hashes, as pip-compile, poetry and uv write them", () => {
    write(
      "requirements.txt",
      [
        "fastapi==0.110.0 \\",
        "    --hash=sha256:0f1e \\",
        "    --hash=sha256:2d3c",
        "    # via -r requirements.in",
        'httpx==0.27.0 ; python_version >= "3.9" \\',
        "    --hash=sha256:4b5a",
      ].join("\n"),
    );
    expect(readPythonDependencies(dir)).toEqual({
      named: [
        { name: "fastapi", where: "requirements.txt" },
        { name: "httpx", where: "requirements.txt" },
      ],
      unread: [],
    });
  });

  it.each([
    "fastapi===0.110.0",
    "fastapi[standard] === 0.110.0",
    "fastapi==${FASTAPI_VERSION}",
    "fastapi>=0.110;",
    "fastapi --hash=sha256:0f1e",
    'fastapi==0.110.0 --config-settings "a=b"',
    "fastapi==0.110.0 -C a=b",
    "fastapi @ https://example.invalid/fastapi.whl ; python_version > '3'",
    "git+https://example.invalid/fork.git@main#egg=fastapi",
    "git+https://example.invalid/fork.git#subdirectory=api&egg=fastapi[all]",
    "-e git+https://example.invalid/fork.git#egg=fastapi",
    "--editable=git+https://example.invalid/fork.git#egg=fastapi",
  ])("reads the name out of `%s`, which the parser refuses", (line) => {
    write("requirements.txt", `${line}\n`);
    expect(readPythonDependencies(dir)).toEqual({
      named: [{ name: "fastapi", where: "requirements.txt" }],
      unread: [],
    });
  });

  it.each([
    "git+https://example.invalid/fastapi.git@main",
    "./libs/shared",
    "libs/shared",
    "../shared[extra]",
    "--editable=./libs/shared",
  ])("reads no name out of `%s`, and says so", (line) => {
    write("requirements.txt", `${line}\n`);
    const { named, unread } = readPythonDependencies(dir);
    expect(named).toEqual([]);
    expect(unread).toHaveLength(1);
  });

  it("reads a line that continues onto the next", () => {
    write("requirements.txt", "fast\\\napi\n");
    expect(names()).toEqual(["fastapi"]);
  });

  it("follows an include, and a constraints file too", () => {
    write("requirements.txt", "-r base.txt\n-c constraints.txt\n");
    write("base.txt", "fastapi\n");
    write("constraints.txt", "pydantic==2.6.0\n");
    expect(names()).toEqual(["fastapi", "pydantic"]);
  });

  it("follows an include written out in full", () => {
    write(
      "requirements.txt",
      "--requirement base.txt\n--constraint=constraints.txt\n",
    );
    write("base.txt", "fastapi\n");
    write("constraints.txt", "pydantic==2.6.0\n");
    expect(names()).toEqual(["fastapi", "pydantic"]);
  });

  it("says so when an include names a file that is not there", () => {
    write("requirements.txt", "-r nowhere.txt\n");
    expect(readPythonDependencies(dir).unread[0]?.reason).toContain(
      "nowhere.txt",
    );
  });

  it("stops at a file that includes itself", () => {
    write("requirements.txt", "-r requirements.txt\nfastapi\n");
    expect(names()).toEqual(["fastapi"]);
  });

  it("records a URL install rather than dropping it", () => {
    write("requirements.txt", "https://example.invalid/wheels/thing.whl\n");
    const { named, unread } = readPythonDependencies(dir);
    expect(named).toEqual([]);
    expect(unread[0]?.reason).toContain("doesn't state a library name");
  });

  it("records an editable install, which names a path rather than a library", () => {
    write("requirements.txt", "-e ./libs/shared\n");
    expect(readPythonDependencies(dir).unread[0]?.reason).toContain(
      "installs from a path",
    );
  });

  it("reads the standard pyproject table", () => {
    write(
      "pyproject.toml",
      '[project]\nname = "svc"\ndependencies = ["fastapi>=0.110", "httpx"]\n',
    );
    expect(names()).toEqual(["fastapi", "httpx"]);
  });

  it("reads both of poetry's tables", () => {
    write(
      "pyproject.toml",
      [
        "[tool.poetry.dependencies]",
        'python = "^3.11"',
        'fastapi = "^0.110"',
        'flask-restx = { version = "^1.3" }',
        "",
        "[tool.poetry.dev-dependencies]",
        'pytest = "^8.0"',
      ].join("\n"),
    );
    // The interpreter itself is not a library anybody ships a pack for.
    expect(names()).toEqual(["fastapi", "flask-restx", "pytest"]);
  });

  it("reads the dependency groups and the optional extras", () => {
    write(
      "pyproject.toml",
      [
        "[project]",
        'name = "svc"',
        'dependencies = ["httpx"]',
        "",
        "[project.optional-dependencies]",
        'postgres = ["psycopg>=3"]',
        "",
        "[dependency-groups]",
        'prod = ["django[argon2]==5.2.*", "jinja2"]',
        'dev = [{ include-group = "prod" }, "pytest"]',
      ].join("\n"),
    );
    expect(names()).toEqual(["django", "httpx", "jinja2", "psycopg", "pytest"]);
  });

  it("says so when a project declares its dependencies dynamic", () => {
    write(
      "pyproject.toml",
      '[project]\nname = "svc"\ndynamic = ["dependencies"]\n',
    );
    expect(readPythonDependencies(dir).unread[0]?.reason).toContain("dynamic");
  });

  it("says so when pyproject will not parse", () => {
    write("pyproject.toml", "[project\n");
    expect(readPythonDependencies(dir).unread[0]?.reason).toContain("TOML");
  });

  it("reads Pipfile, which is TOML keyed by library name", () => {
    write(
      "Pipfile",
      '[packages]\nfastapi = "*"\n\n[dev-packages]\npytest = "*"\n',
    );
    expect(names()).toEqual(["fastapi", "pytest"]);
  });

  it("reads setup.cfg, the declarative sibling of setup.py", () => {
    write(
      "setup.cfg",
      "[options]\ninstall_requires =\n    fastapi>=0.110\n    httpx\n",
    );
    expect(names()).toEqual(["fastapi", "httpx"]);
  });

  it("says so when setup.cfg points install_requires at another file", () => {
    // setuptools reads `file:` and `attr:` at build time.
    write(
      "setup.cfg",
      "[options]\ninstall_requires = file: requirements.txt\n",
    );
    const { named, unread } = readPythonDependencies(dir);
    expect(named).toEqual([]);
    expect(unread[0]?.where).toBe("setup.cfg");
    expect(unread[0]?.reason).toContain("another file");
  });

  it("says so when setup.cfg points install_requires at a package attribute", () => {
    write(
      "setup.cfg",
      "[options]\ninstall_requires =\n    attr: mypkg.__requires__\n",
    );
    expect(readPythonDependencies(dir).unread[0]?.reason).toContain(
      "attribute of the package",
    );
  });

  it("reads a setup.py whose list is written out", () => {
    write(
      "setup.py",
      'setup(name="svc", install_requires=["fastapi", "httpx"])\n',
    );
    expect(names()).toEqual(["fastapi", "httpx"]);
  });

  it("says so when setup.py computes its list instead of writing one", () => {
    write(
      "setup.py",
      "setup(name='svc', install_requires=read_requirements())\n",
    );
    const { named, unread } = readPythonDependencies(dir);
    expect(named).toEqual([]);
    expect(unread[0]?.reason).toContain("computed");
  });

  it("says so when a conda environment file is the only manifest", () => {
    write("environment.yml", "name: svc\n");
    expect(readPythonDependencies(dir).unread[0]?.reason).toContain("conda");
  });
});

describe("readInstallRequires", () => {
  it("reads a list of literals", () => {
    const reading = readInstallRequires('install_requires=["a", "b"]');
    expect(reading).toMatchObject({ kind: "written", value: ["a", "b"] });
  });

  it("abstains on a list that is partly built at run time", () => {
    const reading = readInstallRequires('install_requires=["a", *extras]');
    expect(reading.kind).toBe("unreadable");
  });

  it("is absent when the file states no install_requires at all", () => {
    expect(readInstallRequires("setup(name='svc')").kind).toBe("absent");
  });
});

describe("readRubyDependencies", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-ruby-deps-"));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("reads the gems a lock file names as this project's own", () => {
    fs.writeFileSync(
      path.join(dir, "Gemfile.lock"),
      [
        "GEM",
        "  remote: https://rubygems.org/",
        "  specs:",
        "    graphql (2.3.5)",
        "    rack (3.0.0)",
        "",
        "DEPENDENCIES",
        "  graphql (~> 2.0)",
        "",
        "BUNDLED WITH",
        "   2.5.9",
      ].join("\n"),
    );
    // rack is something graphql pulled in, not something this project asked for.
    expect(readRubyDependencies(dir).named.map((d) => d.name)).toEqual([
      "graphql",
    ]);
  });

  it("says why a Gemfile on its own is not read", () => {
    fs.writeFileSync(path.join(dir, "Gemfile"), 'gem "graphql"\n');
    const { named, unread } = readRubyDependencies(dir);
    expect(named).toEqual([]);
    expect(unread[0]?.reason).toContain("Gemfile.lock");
  });

  it("has nothing to say about a directory with neither", () => {
    expect(readRubyDependencies(dir)).toEqual({ named: [], unread: [] });
  });
});

describe("readGoDependencies", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-go-deps-"));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function write(files: Record<string, string>): void {
    for (const [relative, contents] of Object.entries(files)) {
      const file = path.join(dir, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, contents);
    }
  }

  const GO_MOD = [
    "module example.com/shop",
    "",
    "go 1.24",
    "",
    "require (",
    "\tgithub.com/go-chi/chi/v5 v5.1.0",
    "\tgithub.com/lib/pq v1.10.9",
    "\tgithub.com/jinzhu/inflection v1.0.0 // indirect",
    ")",
    "",
  ].join("\n");

  it("reads the libraries the project imports, and leaves out the indirect ones", () => {
    write({ "go.mod": GO_MOD, "main.go": "package main\n" });
    expect(readGoDependencies(dir)).toEqual({
      named: [
        { name: "github.com/go-chi/chi/v5", where: "go.mod" },
        { name: "github.com/lib/pq", where: "go.mod" },
      ],
      unread: [],
    });
  });

  it("reads every module below it, since one run reads them all", () => {
    write({
      "go.work": "go 1.24\n\nuse (\n\t./api\n\t./worker\n)\n",
      "api/go.mod":
        "module example.com/api\n\nrequire github.com/gin-gonic/gin v1.10.0\n",
      "api/main.go": "package main\n",
      "worker/go.mod":
        "module example.com/worker\n\nrequire github.com/lib/pq v1.10.9\n",
      "worker/main.go": "package main\n",
    });
    expect(readGoDependencies(dir).named).toEqual([
      { name: "github.com/gin-gonic/gin", where: path.join("api", "go.mod") },
      { name: "github.com/lib/pq", where: path.join("worker", "go.mod") },
    ]);
  });

  it("leaves out a module that only has test code", () => {
    write({
      "go.mod": "module example.com/shop\n",
      "main.go": "package main\n",
      "loader/testdata/app/go.mod":
        "module example.com/sample\n\nrequire github.com/gin-gonic/gin v1.10.0\n",
      "loader/testdata/app/main.go": "package main\n",
    });
    expect(readGoDependencies(dir).named).toEqual([]);
  });

  it("says why a go.mod is not read in full", () => {
    write({ "go.mod": "go 1.24\n", "main.go": "package main\n" });
    expect(readGoDependencies(dir)).toEqual({
      named: [],
      unread: [
        {
          where: "go.mod",
          reason:
            "suss couldn't read all of it, because it has no module line.",
        },
      ],
    });
  });

  it("has nothing to say about a folder whose modules are all below it", () => {
    write({ "api/go.mod": GO_MOD, "api/main.go": "package main\n" });
    expect(readGoDependencies(dir)).toEqual({ named: [], unread: [] });
  });
});

describe("normalizePythonName", () => {
  it("makes one library out of the three ways pip lets you spell it", () => {
    expect(normalizePythonName("Flask-RESTX")).toBe("flask-restx");
    expect(normalizePythonName("flask_restx")).toBe("flask-restx");
    expect(normalizePythonName("flask.restx")).toBe("flask-restx");
  });
});
