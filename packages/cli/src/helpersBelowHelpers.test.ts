/**
 * A client in TypeScript, Python and Ruby that leaves its status test to a
 * helper, which leaves it to another one, end to end. However many helpers
 * there are, the client is right when one of them keeps the failures out,
 * and wrong when none does.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { checkAll } from "@suss/checker";

import {
  type CachedLanguage,
  RUN_IN_LANGUAGE,
} from "./__fixtures__/languageRuns.js";
import {
  functionOf,
  readSmallProject,
  SMALL_CLIENT_LANGUAGES,
} from "./__fixtures__/smallClients.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const SERVER = `
from fastapi import FastAPI
from fastapi.responses import JSONResponse

app = FastAPI()


@app.get("/item")
def get_item(mode: str = "ok"):
    if mode == "missing":
        return JSONResponse(status_code=404, content={"error": "not_found"})
    if mode == "invalid":
        return JSONResponse(status_code=422, content={"error": "invalid"})
    return JSONResponse(status_code=200, content={"title": "Widget"})
`;

/** What a helper does with the response before it hands it on. */
type Test = "none" | "throwsUnlessOk" | "throwsOn404";

interface Helper {
  name: string;
  test: Test;
  handsTo: readonly string[];
  /** Set in a circle, which would never end if each helper always called the next. */
  sometimes?: true;
}

interface Written {
  packs: string[];
  extension: string;
  header: string;
  tests: Record<Test, string>;
  helper: (name: string, lines: readonly string[]) => string;
  call: (name: string) => string;
  sometimes: (call: string) => string;
  client: (name: string, helper: string) => string;
  /** A file with one function that others import, and how they import and call it. */
  shared: (name: string, lines: readonly string[]) => string;
  importing: (name: string) => string;
  imported: (name: string) => string;
}

const moduleNamed = (name: string): string =>
  `${name.charAt(0).toUpperCase()}${name.slice(1)}`;

const LANGUAGES: Record<CachedLanguage, Written> = {
  typescript: {
    packs: ["fetch"],
    extension: "ts",
    header: "",
    tests: {
      none: "",
      throwsUnlessOk: 'if (!r.ok) { throw new Error("failed"); }',
      throwsOn404: 'if (r.status === 404) { throw new Error("missing"); }',
    },
    helper: (name, lines) =>
      `export function ${name}(r: Response) {\n${lines.join("\n")}\n}`,
    call: (name) => `${name}(r);`,
    sometimes: (call) => `if (Math.random() > 0.5) { ${call} }\nreturn null;`,
    client: (name, helper) => `export async function ${name}() {
  const res = await fetch("/item");
  ${helper}(res);
  return (await res.json()).title;
}`,
    shared: (name, lines) =>
      `export function ${name}(r: Response) {\n${lines.join("\n")}\n}`,
    importing: (name) => `import { ${name} } from "./${name}.js";\n`,
    imported: (name) => name,
  },
  python: {
    packs: ["requests"],
    extension: "py",
    header: "import random\nimport requests\n",
    tests: {
      none: "    pass",
      throwsUnlessOk: "    if not r.ok:\n        raise ValueError()",
      throwsOn404: "    if r.status_code == 404:\n        raise ValueError()",
    },
    helper: (name, lines) => `def ${name}(r):\n${lines.join("\n")}\n`,
    call: (name) => `    ${name}(r)`,
    sometimes: (call) => `    if random.random() > 0.5:\n    ${call}`,
    client: (name, helper) => `def ${name}():
    res = requests.get("http://api/item")
    ${helper}(res)
    return res.json()["title"]
`,
    shared: (name, lines) => `def ${name}(r):\n${lines.join("\n")}\n`,
    importing: (name) => `from ${name} import ${name}\n`,
    imported: (name) => name,
  },
  ruby: {
    packs: ["faraday"],
    extension: "rb",
    header: 'require "faraday"\nrequire "json"\n',
    tests: {
      none: "",
      throwsUnlessOk: '  raise "failed" unless r.success?',
      throwsOn404: '  raise "missing" if r.status == 404',
    },
    helper: (name, lines) => `def ${name}(r)\n${lines.join("\n")}\nend\n`,
    call: (name) => `  ${name}(r)`,
    sometimes: (call) => `${call} if rand > 0.5`,
    client: (name, helper) => `def ${name}
  res = Faraday.get("http://api/item")
  ${helper}(res)
  JSON.parse(res.body)["title"]
end
`,
    shared: (name, lines) =>
      `module ${moduleNamed(name)}\ndef self.${name}(r)\n${lines.join("\n")}\nend\nend\n`,
    importing: (name) => `require_relative "${name}"\n`,
    imported: (name) => `${moduleNamed(name)}.${name}`,
  },
};

/** `count` helpers, each handing the response to the next `calls` times, with the test in the last one. */
function chain(
  prefix: string,
  count: number,
  test: Test,
  calls = 1,
): [Helper, ...Helper[]] {
  return Array.from({ length: count }, (_, at): Helper => {
    const isLast = at === count - 1;
    return {
      name: `${prefix}${at}`,
      test: isLast ? test : "none",
      handsTo: isLast ? [] : Array(calls).fill(`${prefix}${at + 1}`),
    };
  }) as [Helper, ...Helper[]];
}

/** Helpers that call each other, each only now and then. */
function circle(...helpers: [Helper, ...Helper[]]): [Helper, ...Helper[]] {
  return helpers.map((one) => ({ ...one, sometimes: true })) as [
    Helper,
    ...Helper[],
  ];
}

const RIGHT: Record<string, [Helper, ...Helper[]]> = {
  oneHelper: chain("one", 1, "throwsUnlessOk"),
  twoHelpers: chain("two", 2, "throwsUnlessOk"),
  twentyHelpers: chain("twenty", 20, "throwsUnlessOk"),
  fourCallsEach: chain("four", 6, "throwsUnlessOk", 4),
  testBeforeCircle: circle(
    { name: "ringA", test: "throwsUnlessOk", handsTo: ["ringB"] },
    { name: "ringB", test: "none", handsTo: ["ringA"] },
  ),
};

const WRONG: Record<string, [Helper, ...Helper[]]> = {
  noTestAtTheEnd: chain("no", 3, "none"),
  anotherStatusAtTheEnd: chain("other", 3, "throwsOn404"),
  circleWithoutTest: circle(
    { name: "roundA", test: "none", handsTo: ["roundB"] },
    { name: "roundB", test: "none", handsTo: ["roundA"] },
  ),
  anotherStatusBeforeCircle: circle(
    { name: "loopA", test: "throwsOn404", handsTo: ["loopB"] },
    { name: "loopB", test: "none", handsTo: ["loopA"] },
  ),
};

/** A file with these helpers, and clients that each hand their response to one of them. */
function sourceOf(
  language: CachedLanguage,
  helpers: readonly Helper[],
  clients: readonly (readonly [client: string, helper: string])[],
): string {
  const { header, tests, helper, call, sometimes, client } =
    LANGUAGES[language];
  return [
    header,
    ...helpers.map((one) => {
      const calls = one.handsTo.map(call);
      return helper(one.name, [
        tests[one.test],
        ...(one.sometimes ? calls.map(sometimes) : calls),
      ]);
    }),
    ...clients.map(([name, first]) => client(name, first)),
  ].join("\n");
}

let root: string;
let server: BehavioralSummary[];

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-helpers-below-"));
  server = await readSmallProject(root, {
    language: "python",
    packs: ["fastapi"],
    file: "server.py",
    source: SERVER,
  });
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

/** The statuses each client leaves unhandled, for the clients that do. */
function unhandledIn(
  summaries: readonly BehavioralSummary[],
): Record<string, string[]> {
  const found: Record<string, string[]> = {};
  const { findings } = checkAll([...server, ...summaries]);
  for (const { severity, consumer, description } of findings) {
    const status = /\b4\d\d\b/.exec(description)?.[0];
    if (severity !== "info" && status !== undefined) {
      const client = functionOf(consumer.summary);
      found[client] = [...(found[client] ?? []), status];
    }
  }
  return found;
}

describe("a client whose helper hands the response to another helper", () => {
  it.each(SMALL_CLIENT_LANGUAGES)(
    "is reported in %s only when no helper keeps the failure out",
    async (language) => {
      const { packs, extension } = LANGUAGES[language];
      const helpersOf = { ...RIGHT, ...WRONG };
      const summaries = await readSmallProject(root, {
        language,
        packs,
        file: `client.${extension}`,
        source: sourceOf(
          language,
          Object.values(helpersOf).flat(),
          Object.entries(helpersOf).map(([name, [first]]) => [
            name,
            first.name,
          ]),
        ),
      });

      expect(unhandledIn(summaries)).toEqual({
        noTestAtTheEnd: ["404", "422"],
        anotherStatusAtTheEnd: ["422"],
        circleWithoutTest: ["404", "422"],
        anotherStatusBeforeCircle: ["422"],
      });
    },
  );

  it.each(SMALL_CLIENT_LANGUAGES)(
    "comes out the same in %s whichever helper of a circle is read first",
    async (language) => {
      const { packs, extension } = LANGUAGES[language];
      const ring = circle(
        { name: "first", test: "throwsUnlessOk", handsTo: ["second"] },
        { name: "second", test: "throwsOn404", handsTo: ["third"] },
        { name: "third", test: "none", handsTo: ["first"] },
      );
      const clients = [
        ["clientA", "first"],
        ["clientB", "second"],
        ["clientC", "third"],
      ] as const;
      const read = async (order: readonly (typeof clients)[number][]) =>
        unhandledIn(
          await readSmallProject(root, {
            language,
            packs,
            file: `client.${extension}`,
            source: sourceOf(language, ring, order),
          }),
        );

      const found = await read(clients);
      expect(found).toEqual({
        clientB: ["422"],
        clientC: ["404", "422"],
      });
      expect(await read([...clients].reverse())).toEqual(found);
    },
  );

  it.each(SMALL_CLIENT_LANGUAGES)(
    "is read again in %s for every caller once the last helper changes",
    async (language) => {
      const written = LANGUAGES[language];
      const { packs, extension, tests, shared, client } = written;
      const project = fs.mkdtempSync(path.join(root, "cached-"));
      const cacheDir = fs.mkdtempSync(path.join(root, "cache-"));
      const write = (name: string, ...lines: readonly string[]) =>
        fs.writeFileSync(
          path.join(project, `${name}.${extension}`),
          [written.header, ...lines].join(""),
        );
      fs.writeFileSync(
        path.join(project, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: {
            target: "ES2022",
            module: "nodenext",
            lib: ["ES2022", "DOM"],
            strict: true,
          },
          include: ["*.ts"],
        }),
      );
      for (const name of ["load_a", "load_b"]) {
        write(
          name,
          written.importing("outer"),
          client(name, written.imported("outer")),
        );
      }

      write(
        "outer",
        written.importing("inner"),
        shared("outer", [written.call(written.imported("inner"))]),
      );
      write("inner", shared("inner", [tests.throwsUnlessOk]));
      const run = () =>
        RUN_IN_LANGUAGE[language]({ root: project, specs: packs, cacheDir });

      expect(unhandledIn(await run())).toEqual({});

      write("inner", shared("inner", [tests.throwsOn404]));
      expect(unhandledIn(await run())).toEqual({
        load_a: ["422"],
        load_b: ["422"],
      });
    },
  );
});
