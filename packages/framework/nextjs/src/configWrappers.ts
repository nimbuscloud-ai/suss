/**
 * The library functions that a `next.config` file passes its config
 * through, and the paths each one adds to what the app serves. They were
 * read in the code that each library publishes, in every major version
 * of the range. A `source` that a library sends to `/404`, as nextra
 * does for its `_meta` files, serves nothing and isn't listed.
 */

import type { ConfigWrapper, ConfigWrapperPath } from "@suss/extractor";

interface Added {
  /** `name` returns the function that takes the config, `withPlugin(options)(config)`. */
  curried?: true;
  serves?: readonly ConfigWrapperPath[];
}

const CURRIED: Added = { curried: true };

/** A function that takes the config as its first argument, or for a curried one, whose result does. */
function configWrapper(
  module: string,
  name: string,
  versions: string,
  added: Added = {},
): ConfigWrapper {
  return {
    module,
    name,
    argument: 0,
    versions: { library: packageOf(module), versions },
    ...added,
  };
}

/** The package a module is in: `next-intl` for `next-intl/plugin`. */
function packageOf(module: string): string {
  const parts = module.split("/");
  return parts.slice(0, module.startsWith("@") ? 2 : 1).join("/");
}

const AXIOM_PATHS: readonly ConfigWrapperPath[] = [
  ["/_axiom/web-vitals"],
  ["/_axiom/logs"],
];

const BETTER_STACK_PATHS: readonly ConfigWrapperPath[] = [
  ["/_betterstack/web-vitals"],
  ["/_betterstack/logs"],
];

const HIGHLIGHT_PATHS: readonly ConfigWrapperPath[] = [
  ["/highlight-events"],
  ["/v1/traces"],
  ["/v1/metrics"],
  ["/v1/logs"],
];

const BOT_ID_PREFIX =
  "/149e9513-01fa-4fb0-aad4-566afd725d1b/2d206a39-8ed7-437e-a3be-862e0f06eea3";

export const CONFIG_WRAPPERS: readonly ConfigWrapper[] = [
  configWrapper("@sentry/nextjs", "withSentryConfig", ">=8.0.0 <11.0.0", {
    serves: [[{ argument: 1, option: "tunnelRoute" }]],
  }),
  // Version 7 takes the webpack plugin's options second and its own third.
  configWrapper("@sentry/nextjs", "withSentryConfig", ">=7.0.0 <8.0.0", {
    serves: [[{ argument: 2, option: "tunnelRoute" }]],
  }),

  configWrapper("next-plausible", "withPlausibleProxy", ">=4.0.0 <5.0.0", {
    ...CURRIED,
    serves: [
      [{ argument: 0, option: "scriptPath", whenUnset: "/js/script.js" }],
      [{ argument: 0, option: "apiPath", whenUnset: "/api/event" }],
    ],
  }),
  // The script's file name lists the extensions that are switched on, so
  // any name under `js` may be one.
  configWrapper("next-plausible", "withPlausibleProxy", ">=3.0.0 <4.0.0", {
    ...CURRIED,
    serves: [
      [
        { argument: 0, option: "subdirectory", before: "/", whenUnset: "" },
        "/js/:script",
      ],
      [
        {
          argument: 0,
          option: "subdirectory",
          before: "/",
          whenUnset: "/proxy",
        },
        "/api/event",
      ],
    ],
  }),

  ...["withAxiom", "withAxiomNextConfig"].map((name) =>
    configWrapper("next-axiom", name, ">=0.18.0 <2.0.0", {
      serves: AXIOM_PATHS,
    }),
  ),
  ...[
    "withBetterStack",
    "withBetterStackNextConfig",
    "withLogtail",
    "withLogtailNextConfig",
  ].map((name) =>
    configWrapper("@logtail/next", name, ">=0.5.0 <0.6.0", {
      serves: BETTER_STACK_PATHS,
    }),
  ),
  configWrapper(
    "@highlight-run/next/config",
    "withHighlightConfig",
    ">=7.9.0 <8.0.0",
    { serves: HIGHLIGHT_PATHS },
  ),
  configWrapper("botid/next/config", "withBotId", ">=1.5.0 <2.0.0", {
    serves: [[`${BOT_ID_PREFIX}/a-4-a/c.js`], [`${BOT_ID_PREFIX}/:path*`]],
  }),
  ...["default", "withVercelToolbar"].map((name) =>
    configWrapper("@vercel/toolbar/plugins/next", name, ">=0.2.0 <0.3.0", {
      ...CURRIED,
      serves: [["/.well-known/vercel-toolbar/:path*"]],
    }),
  ),

  // None of these adds a path.
  configWrapper("@next/mdx", "default", ">=14.0.0 <17.0.0", CURRIED),
  configWrapper(
    "@next/bundle-analyzer",
    "default",
    ">=14.0.0 <17.0.0",
    CURRIED,
  ),
  configWrapper("next-intl/plugin", "default", ">=3.0.0 <5.0.0", CURRIED),
  configWrapper("next-pwa", "default", ">=5.6.0 <6.0.0", CURRIED),
  configWrapper("next-pwa", "default", ">=2.6.0 <5.6.0"),
  configWrapper("@ducanh2912/next-pwa", "default", ">=10.0.0 <11.0.0", CURRIED),
  configWrapper("@serwist/next", "default", ">=9.0.0 <10.0.0", CURRIED),
  configWrapper(
    "next-transpile-modules",
    "default",
    ">=4.0.0 <11.0.0",
    CURRIED,
  ),
  configWrapper("next-with-linaria", "default", ">=0.8.0 <2.0.0"),
  configWrapper(
    "@vanilla-extract/next-plugin",
    "createVanillaExtractPlugin",
    ">=2.0.0 <3.0.0",
    CURRIED,
  ),
  configWrapper("nextra", "default", ">=2.0.0 <5.0.0", CURRIED),
  configWrapper("fumadocs-mdx/next", "createMDX", ">=11.0.0 <17.0.0", CURRIED),
  configWrapper("next-contentlayer", "withContentlayer", ">=0.3.0 <0.4.0"),
  configWrapper("next-contentlayer2", "withContentlayer", ">=0.5.0 <0.6.0"),
  configWrapper(
    "next-contentlayer",
    "createContentlayerPlugin",
    ">=0.3.0 <0.4.0",
    CURRIED,
  ),
  configWrapper(
    "next-contentlayer2",
    "createContentlayerPlugin",
    ">=0.5.0 <0.6.0",
    CURRIED,
  ),
  configWrapper(
    "@payloadcms/next/withPayload",
    "withPayload",
    ">=3.0.0 <4.0.0",
  ),
  configWrapper(
    "@posthog/nextjs-config",
    "withPostHogConfig",
    ">=2.0.0 <3.0.0",
  ),
  configWrapper("next-video/process", "withNextVideo", ">=2.0.0 <3.0.0"),

  // `withPlugins([withA, [withB, settings]], config)` calls each function
  // in its first argument on the config in its second.
  ...["default", "withPlugins"].map((name) => ({
    ...configWrapper("next-compose-plugins", name, ">=2.2.0 <3.0.0"),
    argument: 1,
    plugins: 0,
  })),
];
