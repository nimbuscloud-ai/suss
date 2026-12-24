import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { ResolutionStore } from "./facts/store.js";
import { configEntries } from "./servedConfig.js";

import type { ServedBesideEntry } from "@suss/behavioral-ir";
import type { ConfigWrapper, ServedConfig } from "@suss/extractor";

const versions = { library: "shop-plugins", versions: ">=1.0.0 <2.0.0" };

/** Wrappers of a made-up plugin library, one for each way a library writes them. */
const WRAPPERS: readonly ConfigWrapper[] = [
  {
    module: "shop-errors",
    name: "withErrors",
    argument: 0,
    versions,
    serves: [[{ argument: 1, option: "tunnel" }]],
  },
  {
    module: "shop-errors",
    name: "withErrors",
    argument: 0,
    versions: { library: "shop-errors", versions: "<1.0.0" },
    serves: [[{ argument: 2, option: "tunnel" }]],
  },
  {
    module: "shop-stats",
    name: "withStats",
    argument: 0,
    curried: true,
    versions,
    serves: [
      [{ argument: 0, option: "script", whenUnset: "/js/stats.js" }],
      [
        { argument: 0, option: "folder", before: "/", whenUnset: "/stats" },
        "/event",
      ],
    ],
  },
  {
    module: "shop-docs",
    name: "default",
    argument: 0,
    curried: true,
    versions,
  },
  {
    module: "shop-compose",
    name: "default",
    argument: 1,
    plugins: 0,
    versions,
  },
];

const DECLARED: ServedConfig = {
  files: ["shop.config.js"],
  rules: [
    { key: "rewrites", by: "rewrite" },
    { key: "redirects", by: "redirect" },
  ],
  unread: ["i18n"],
  wrappers: WRAPPERS,
};

const CONFIG = `{ async rewrites() { return [{ source: "/old", destination: "/new" }]; } }`;

/** What the config file's entries say, in a file with this source and these beside it. */
function readFrom(...config: Parameters<typeof entriesFrom>): string[] {
  return entriesFrom(...config).map(
    (one) => `${one.by} ${one.path ?? one.pattern ?? one.written}`,
  );
}

function entriesFrom(
  source: string,
  { file = "/shop.config.ts", beside = {} as Record<string, string> } = {},
): ServedBesideEntry[] {
  const project = createTestProject();
  for (const [path, text] of Object.entries(beside)) {
    project.createSourceFile(path, text, { overwrite: true });
  }
  const sourceFile = project.createSourceFile(file, source, {
    overwrite: true,
  });
  const store = new ResolutionStore([...WRAPPERS]);
  return configEntries(DECLARED, file, { sourceFile, store }, "pathToRegexp");
}

describe("the config behind a library function", () => {
  it.each([
    [
      "takes it and returns it",
      `import { withErrors } from "shop-errors";
       const config = ${CONFIG};
       export default withErrors(config, { org: "shop" });`,
      ["rewrite /old"],
    ],
    [
      "takes its options first",
      `import withDocs from "shop-docs";
       export default withDocs({ theme: "plain" })(${CONFIG});`,
      ["rewrite /old"],
    ],
    [
      "is kept in a variable after its options",
      `import makeDocs from "shop-docs";
       const withDocs = makeDocs();
       const config = ${CONFIG};
       export default withDocs(config);`,
      ["rewrite /old"],
    ],
    [
      "takes the config from another one",
      `import { withErrors } from "shop-errors";
       import makeDocs from "shop-docs";
       const withDocs = makeDocs();
       export default withErrors(withDocs(${CONFIG}), { tunnel: "/errors" });`,
      ["rewrite /old", "rewrite /errors"],
    ],
    [
      "takes a config that is empty",
      `import { withErrors } from "shop-errors";
       export default withErrors({}, { tunnel: "/errors" });`,
      ["rewrite /errors"],
    ],
    [
      "is required",
      `const { withErrors } = require("shop-errors");
       const withDocs = require("shop-docs")({ theme: "plain" });
       module.exports = withErrors(withDocs(${CONFIG}), { tunnel: "/errors" });`,
      ["rewrite /old", "rewrite /errors"],
    ],
    [
      "is only called in some environments",
      `import { withErrors } from "shop-errors";
       const config = ${CONFIG};
       const exported = process.env.DSN ? withErrors(config, { tunnel: "/errors" }) : config;
       export default exported;`,
      ["rewrite /old", "rewrite /errors"],
    ],
    [
      "replaces the variable the config is in",
      `import { withErrors } from "shop-errors";
       let config = ${CONFIG};
       if (process.env.DSN) {
         config = withErrors(config, { tunnel: "/errors" });
       }
       export default config;`,
      ["rewrite /old", "rewrite /errors"],
    ],
    [
      "is called in the project's own helper",
      `import { withErrors } from "shop-errors";
       function withDefaults(config: object) {
         return withErrors(config, { tunnel: "/errors" });
       }
       export default withDefaults(${CONFIG});`,
      ["rewrite /old", "rewrite /errors"],
    ],
    [
      "is listed for another one to call",
      `import withPlugins from "shop-compose";
       import makeDocs from "shop-docs";
       import { withStats } from "shop-stats";
       export default withPlugins(
         [makeDocs(), [withStats({ folder: "numbers" }), { compress: true }]],
         ${CONFIG},
       );`,
      ["rewrite /old", "rewrite /js/stats.js", "rewrite /numbers/event"],
    ],
  ])("reads the config when the function %s", (_, source, entries) => {
    expect(readFrom(source)).toEqual(entries);
  });

  it.each([
    ["a function", `export default () => (${CONFIG});`],
    [
      "an async function",
      `export default async (phase: string) => {
         const settings = await load(phase);
         return ${CONFIG};
       };`,
    ],
    [
      "a declared function",
      `export default async function config() { return ${CONFIG}; }`,
    ],
    [
      "a function a wrapper takes",
      `import { withErrors } from "shop-errors";
       module.exports = withErrors(async () => (${CONFIG}));`,
    ],
    [
      "a call of the project's own function",
      `const build = () => (${CONFIG});
       module.exports = build();`,
    ],
    ["module.exports", `module.exports = ${CONFIG};`],
    [
      "module.exports of a name",
      `const config = ${CONFIG};
       module.exports = config;`,
    ],
    ["a typed object", `export default ${CONFIG} satisfies object as object;`],
  ])("reads a config exported as %s", (_, source) => {
    expect(readFrom(source)).toEqual(["rewrite /old"]);
    expect(readFrom(source, { file: "/shop.config.js" })).toEqual([
      "rewrite /old",
    ]);
  });

  it("reads a config another file writes and wraps", () => {
    expect(
      readFrom(
        `import shared from "./shared";
         import { withErrors } from "shop-errors";
         export default withErrors(shared);`,
        {
          beside: {
            "/shared.ts": `
              import { withStats } from "shop-stats";
              export default withStats({ script: "/a.js", folder: "b" })(${CONFIG});
            `,
          },
        },
      ),
    ).toEqual(["rewrite /old", "rewrite /a.js", "rewrite /b/event"]);
  });
});

describe("what a file adds to the config after writing it", () => {
  const WRITTEN = "const config: any = { compress: true };";
  const EVERY_PATH = ["config the object the config file exports"];

  it.each([
    [
      "a key set to a function",
      `${WRITTEN} config.rewrites = ${CONFIG}.rewrites; config.redirects = async () => [{ source: "/home" }]; export default config;`,
      ["rewrite /old", "redirect /home"],
    ],
    [
      "a key set in some environments",
      `${WRITTEN} if (process.env.HOME) { config.redirects = async () => [{ source: "/home" }]; } export default config;`,
      ["redirect /home"],
    ],
    [
      "a key set to another function in some environments",
      `const old = async () => [{ source: "/old" }];
       async function added() { return [{ source: "/new" }]; }
       ${WRITTEN} config.redirects = process.env.OLD ? old : undefined;
       if (process.env.NEW) { config.redirects = added; }
       export default config;`,
      ["redirect /old", "redirect /new"],
    ],
    [
      "a key set to a function suss can't read",
      `import { rules } from "other"; ${WRITTEN} config.redirects = process.env.OLD ? rules : undefined; export default config;`,
      ["redirect the rules redirects returns"],
    ],
    [
      "a key set through another name for it",
      `${WRITTEN} const same = config; same.i18n = {}; export default config;`,
      ["config i18n"],
    ],
    [
      "a key that moves every route",
      `${WRITTEN} if (process.env.LOCALES) { config["i18n"] = { locales: [] }; } export default config;`,
      ["config i18n"],
    ],
    [
      "a key no pack asks about",
      `${WRITTEN} config.images = {}; config.images.domains = []; export default config;`,
      [],
    ],
    [
      "a key suss can't read",
      `import { key } from "other"; ${WRITTEN} config[key] = 1; export default config;`,
      ["config a key the config spreads or computes"],
    ],
    [
      "the keys of another object",
      `${WRITTEN} Object.assign(config, ${CONFIG}); export default config;`,
      ["rewrite /old"],
    ],
    [
      "the keys of an object suss can't read",
      `import { shared } from "other"; ${WRITTEN} Object.assign(config, shared); export default config;`,
      EVERY_PATH,
    ],
    [
      "whatever a function adds that it's passed to",
      `import { addDocs } from "other"; ${WRITTEN} addDocs(config); console.log(config); export default config;`,
      ["wrapper addDocs"],
    ],
    [
      "whatever each function in a list adds to it",
      `import { all } from "other"; ${WRITTEN} all.forEach((plugin) => plugin(config)); export default config;`,
      ["wrapper plugin"],
    ],
    [
      "a key the project's own function sets",
      `function addLocales(config: any) { config.i18n = {}; return config; }
       ${WRITTEN} export default addLocales(config);`,
      ["config i18n"],
    ],
    [
      "a key set on what a wrapper returned",
      `import { withErrors } from "shop-errors";
       const config: any = withErrors({}); config.i18n = {}; export default config;`,
      ["config i18n"],
    ],
    [
      "a key of module.exports",
      `module.exports = {}; module.exports.redirects = async () => [{ source: "/home" }];`,
      ["redirect /home"],
    ],
    [
      "copied onto module.exports",
      `Object.assign(module.exports, { redirects: async () => [{ source: "/home" }] });`,
      ["redirect /home"],
    ],
    [
      "a wrapper around module.exports",
      `const { withErrors } = require("shop-errors");
       module.exports = ${CONFIG};
       if (process.env.DSN) { module.exports = withErrors(module.exports, { tunnel: "/errors" }); }`,
      ["rewrite /old", "rewrite /errors"],
    ],
  ])("is read when it's %s", (_, source, entries) => {
    expect(readFrom(source)).toEqual(entries);
  });
});

describe("an object the config is put together from", () => {
  it.each([
    ["is copied into a new one", `Object.assign({}, { a: 1 }, ${CONFIG})`],
    ["is spread", `{ compress: true, ...${CONFIG} }`],
    [
      "is a key of another",
      `{ site: process.env.CI ? ${CONFIG} : undefined, docs: {} }.site`,
    ],
    [
      "is spread in some environments",
      `{ ...(process.env.OLD && ${CONFIG}), ...(process.env.CI ? { a: 1 } : undefined) }`,
    ],
  ])("is read when it %s", (_, written) => {
    expect(readFrom(`export default ${written};`)).toEqual(["rewrite /old"]);
  });

  it("may have any key when suss can't read it", () => {
    for (const spread of ["...shared", "...(process.env.CI && shared)"]) {
      expect(
        readFrom(
          `import { shared } from "other"; export default { ${spread}, async redirects() { return [{ source: "/home" }]; } };`,
        ),
      ).toEqual([
        "redirect /home",
        "config a key the config spreads or computes",
      ]);
    }
  });
});

describe("what a library function adds to the config", () => {
  const withTunnel = (options: string): string[] =>
    readFrom(`
      import { withErrors } from "shop-errors";
      declare const shared: { tunnel?: string };
      const tunnel = "/errors";
      export default withErrors({}, ${options});
    `);

  it("is the path in its options, however they are written", () => {
    expect(withTunnel("{ tunnel }")).toEqual(["rewrite /errors"]);
    expect(withTunnel(`{ ...{ tunnel: "/a" } }`)).toEqual(["rewrite /a"]);
  });

  it("is what every version the pack describes adds", () => {
    expect(withTunnel("{}, { tunnel }")).toEqual(["rewrite /errors"]);
    expect(withTunnel(`{ tunnel: "/a" }, { tunnel: "/b" }`)).toEqual([
      "rewrite /a",
      "rewrite /b",
    ]);
  });

  it("is nothing when the options leave the path out or say to make one up", () => {
    expect(withTunnel(`{ org: "shop" }`)).toEqual([]);
    expect(withTunnel("{ tunnel: undefined }")).toEqual([]);
    expect(withTunnel("{ tunnel: true }")).toEqual([]);
    expect(withTunnel("undefined")).toEqual([]);
  });

  it("is in doubt when suss can't read the option", () => {
    const doubt = ["wrapper withErrors"];
    expect(withTunnel("{ tunnel: process.env.TUNNEL }")).toEqual(doubt);
    expect(withTunnel("{ ...shared }")).toEqual(doubt);
    expect(withTunnel("shared")).toEqual(doubt);
  });
});

describe("a config passed to a function no pack describes", () => {
  it.each([
    [
      "directly",
      `import { withOther } from "other";
       export default withOther(${CONFIG});`,
      ["rewrite /old", "wrapper withOther"],
    ],
    [
      "after its options",
      `import other from "other";
       export default other.make({ level: 2 })(${CONFIG});`,
      ["rewrite /old", "wrapper other.make"],
    ],
    [
      "inside a known one",
      `import { withErrors } from "shop-errors";
       import { withOther } from "other";
       export default withErrors(withOther(${CONFIG}), { tunnel: "/errors" });`,
      ["rewrite /old", "rewrite /errors", "wrapper withOther"],
    ],
    [
      "that calls the known ones it's given",
      `import { compose } from "redux";
       import { withErrors } from "shop-errors";
       import { withStats } from "shop-stats";
       export default compose(withErrors, withStats({ script: "/a.js" }))(${CONFIG});`,
      [
        "rewrite /old",
        "rewrite /a.js",
        "rewrite /stats/event",
        "wrapper compose",
      ],
    ],
    [
      "through a list of functions",
      `import { withStats } from "shop-stats";
       const plugins = [withStats()];
       const config = (phase: string) => (${CONFIG});
       export default (phase: string) =>
         plugins.reduce((acc, plugin) => plugin(acc), config(phase));`,
      [
        "rewrite /old",
        "rewrite /js/stats.js",
        "rewrite /stats/event",
        "wrapper plugins.reduce",
      ],
    ],
    [
      "from a list for a known one",
      `import withPlugins from "shop-compose";
       import withOther from "other";
       export default withPlugins([withOther], ${CONFIG});`,
      ["rewrite /old", "wrapper withOther"],
    ],
  ])("is still read when it's passed %s", (_, source, entries) => {
    expect(readFrom(source)).toEqual(entries);
  });

  it("covers every path when the function isn't passed a config", () => {
    const everyPath = ["config the object the config file exports"];
    expect(
      readFrom(
        `import { makeConfig } from "other"; export default makeConfig();`,
      ),
    ).toEqual(everyPath);
    expect(
      readFrom(
        `import { makeConfig } from "other"; export default makeConfig("shop");`,
      ),
    ).toEqual(everyPath);
    expect(readFrom(`export { config as default } from "other";`)).toEqual(
      everyPath,
    );
  });
});

describe("the lists of rules a config returns", () => {
  const rules = (returned: string): string[] =>
    readFrom(`
      import { legacy } from "other";
      const preview = [{ source: "/preview", destination: "/" }];
      export default {
        async rewrites() {
          ${returned}
        },
      };
    `);

  const OLD = `{ source: "/old", destination: "/" }`;

  it.each([
    ["spreads another", `return [...preview, ${OLD}];`],
    [
      "spreads one in some environments",
      `return [...(process.env.PREVIEW ? preview : []), ${OLD}];`,
    ],
    [
      "is in an object of lists",
      `return { beforeFiles: preview, fallback: [${OLD}] };`,
    ],
    [
      "is one of two the function returns",
      `if (process.env.PREVIEW) { return preview; } return [${OLD}];`,
    ],
    [
      "has a rule pushed to it",
      `const list = [...preview]; if (process.env.OLD) { list.push(${OLD}); } return { afterFiles: list };`,
    ],
    [
      "has empty places filtered out of it",
      `const list = [preview[0], process.env.OLD ? ${OLD} : null].filter(Boolean); return list;`,
    ],
    [
      "has a rule beside a test",
      `return [...preview, process.env.OLD && ${OLD}].filter((one) => one);`,
    ],
    ["is joined with another", `return preview.concat([${OLD}]);`],
    [
      "has rules written in parts",
      `const has = [{ type: "host", value: legacy.host }];
       const parts = {
         preview: legacy.off ? null : { has, source: "/preview" },
         old: { source: "/old", has },
       };
       return [
         parts.preview ? { ...parts.preview, destination: \`/\${legacy.at}\` } : null,
         ...(legacy.on ? [{ ...parts.old, destination: \`/\${legacy.at}\` }] : []),
       ].filter((one) => one);`,
    ],
  ])("are read when one %s", (_, returned) => {
    expect(rules(returned)).toEqual(["rewrite /preview", "rewrite /old"]);
  });

  it("have each path a source may be", () => {
    expect(
      rules(`return [{ source: process.env.OLD ? "/old" : "/new" }];`),
    ).toEqual(["rewrite /new", "rewrite /old"]);
    expect(rules("return ['/a', '/b'].map((at) => ({ source: at }));")).toEqual(
      ["rewrite the rules rewrites returns"],
    );
  });

  it("have a path with any text in the place of what suss can't read", () => {
    const [locales] = rules(
      'return [{ source: `/:locale(${legacy.join("|")})/preview` }];',
    );
    expect(locales).toBe("rewrite ^\\/(?:(?:.*))\\/preview\\/?$");
    const [prefix] = rules("return [{ source: `${legacy}/preview` }];");
    expect(prefix).toBe("rewrite ^(?:(?:.*))\\/preview\\/?$");
  });

  it.each([
    ["one spreads a list", "return [...preview, ...legacy];"],
    [
      "the object of lists spreads another",
      "return { beforeFiles: preview, ...legacy };",
    ],
    [
      "a loop adds rules",
      "const list = [...preview, ...legacy]; for (const at of legacy) { list.push({ source: at }); } return list;",
    ],
    [
      "a function of another package may change it",
      "const list = [...(process.env.OLD ? preview : [])]; legacy(list); return list;",
    ],
  ])("cover every path when %s suss can't read", (_, returned) => {
    expect(rules(returned)).toEqual([
      "rewrite /preview",
      "rewrite the rules rewrites returns",
    ]);
  });
});

describe("a rule that may not serve the requests at its path", () => {
  const ASKS_MORE =
    "it asks for more than the path, such as a host or a header";
  const PATH_UNREAD = "suss couldn't read its path";
  const PART_UNREAD = "suss couldn't read all of its path";
  const HOST = `[{ type: "host", value: "docs.example.com" }]`;

  /** Each rule's line, counted from the one that follows the function's name, with its text, why it may not serve a request and why its path went unread. */
  const doubts = (returned: string) =>
    entriesFrom(
      `import { legacy, locales } from "other"; export default { async redirects() {\n${returned}\n} };`,
    ).map(({ line, written, mayNotServe = "", unreadPath }) => [
      line - 1,
      written,
      mayNotServe,
      unreadPath?.why ?? "",
    ]);

  it.each([
    ["has", `return [{ source: "/a", has: ${HOST}, destination: "/" }];`],
    ["missing", `return [{ source: "/a", missing: ${HOST} }];`],
    [
      "has, under a name",
      `const has = ${HOST}; return [{ source: "/a", has }];`,
    ],
    ["has, from elsewhere", `return [{ source: "/a", has: legacy.has }];`],
    [
      "has, on a rule it spreads",
      `const rule = { source: "/a", has: ${HOST} }; return [...legacy.rules, { ...rule }];`,
    ],
    [
      "has, beside a rule it spreads",
      `const rule = { source: "/a" }; return [...legacy.rules, { ...rule, has: ${HOST} }];`,
    ],
  ])("has conditions in %s", (_, returned) => {
    expect(doubts(returned)[0]).toEqual([1, "/a", ASKS_MORE, ""]);
  });

  it.each([
    ["an empty list", "[]"],
    ["undefined", "undefined"],
  ])("serves every one when has is %s", (_, has) => {
    expect(doubts(`return [{ source: "/a", has: ${has} }];`)).toEqual([
      [1, "/a", "", ""],
    ]);
  });

  it("has a path suss couldn't read, or only read in part", () => {
    expect(
      doubts(`return [
        { source: legacy.at },
        { source: process.env.AT ?? "/a" },
        {
          source: "/b",
          ...legacy.rule,
        },
        { source: \`/:locale(\${locales.join("|")})/c\` },
        { source: "/d{/:rest}?" },
        { source: \`/\${legacy.at}/e\`, has: ${HOST} },
      ];`),
    ).toEqual([
      [2, "legacy.at", "", PATH_UNREAD],
      [3, `process.env.AT ?? "/a"`, "", PATH_UNREAD],
      [5, "/b", "", PATH_UNREAD],
      [8, `/:locale(\${locales.join("|")})/c`, "", PART_UNREAD],
      [9, "/d{/:rest}?", "", PATH_UNREAD],
      [10, "/${legacy.at}/e", ASKS_MORE, PART_UNREAD],
    ]);
  });

  it("is found where the source writes it, also in a list that's changed later", () => {
    expect(
      doubts(`const list = [
        { source: "/a" },
        { source: "/a", has: ${HOST} },
      ];
      if (process.env.OLD) {
        list.push({ source: "/b" });
      }
      return list;`),
    ).toEqual([
      [2, "/a", "", ""],
      [3, "/a", ASKS_MORE, ""],
      [8, "/b", "", ""],
    ]);
  });
});
