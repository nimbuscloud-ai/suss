/**
 * The names are written out here because `isBuiltin` goes by the version
 * of Node that suss runs on. A version that drops or adds one of them would
 * change the summaries, and these tests fail when that happens.
 */

import { describe, expect, it } from "vitest";

import { nodeLoadsItsOwn } from "./nodeOwnModules.js";

const WITHOUT_PREFIX =
  "assert assert/strict async_hooks buffer child_process cluster console constants crypto dgram diagnostics_channel dns dns/promises domain events fs fs/promises http http2 https inspector inspector/promises module net os path path/posix path/win32 perf_hooks process punycode querystring readline readline/promises repl stream stream/consumers stream/promises stream/web string_decoder sys timers timers/promises tls trace_events tty url util util/types v8 vm wasi worker_threads zlib".split(
    " ",
  );

const PACKAGES = ["sqlite", "test", "test/reporters", "sea", "punycode/"];

const installedAs = (specifier: string) =>
  `/app/node_modules/${specifier}/index.js`;

describe("nodeLoadsItsOwn", () => {
  it("is true for each module Node has without the prefix", () => {
    expect(
      WITHOUT_PREFIX.filter((one) => !nodeLoadsItsOwn(one, installedAs(one))),
    ).toEqual([]);
  });

  it("is false for a name Node only has with the prefix, or one with a slash at the end", () => {
    expect(
      PACKAGES.filter((one) => nodeLoadsItsOwn(one, installedAs(one))),
    ).toEqual([]);
  });

  it("is false for a file of the project", () => {
    expect(nodeLoadsItsOwn("events", "/app/src/events.ts")).toBe(false);
  });
});
