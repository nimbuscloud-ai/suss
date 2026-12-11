import { describe, expect, it } from "vitest";

import { readGemfileLock, versionReaches } from "./gemfileLock.js";

const LOCK = [
  "GIT",
  "  remote: https://example.com/forked/rack-attack.git",
  "  revision: 0123abc",
  "  specs:",
  "    rack-attack (6.7.0)",
  "      rack (>= 1.0, < 4)",
  "",
  "PATH",
  "  remote: engines/billing",
  "  specs:",
  "    billing (0.1.0)",
  "",
  "GEM",
  "  remote: https://rubygems.org/",
  "  specs:",
  "    activerecord (7.2.3.1)",
  "      activemodel (= 7.2.3.1)",
  "      activesupport (= 7.2.3.1)",
  "    nokogiri (1.18.10-arm64-darwin)",
  "      racc (~> 1.4)",
  "    rack (3.1.16)",
  "",
  "PLATFORMS",
  "  arm64-darwin",
  "",
  "DEPENDENCIES",
  "  activerecord (~> 7.2)",
  "  billing!",
  "  rack-attack!",
  "",
  "BUNDLED WITH",
  "   2.5.22",
  "",
].join("\n");

describe("reading a Gemfile.lock", () => {
  it("reads the gems the Gemfile asks for, without the ones they pull in", () => {
    expect(readGemfileLock(LOCK).dependencies).toEqual([
      "activerecord",
      "billing",
      "rack-attack",
    ]);
  });

  it("reads the version locked for every gem it installs, from each kind of source", () => {
    const { versions } = readGemfileLock(LOCK);
    expect(versions.get("activerecord")).toBe("7.2.3.1");
    expect(versions.get("rack-attack")).toBe("6.7.0");
    expect(versions.get("billing")).toBe("0.1.0");
    expect(versions.get("nokogiri")).toBe("1.18.10-arm64-darwin");
    expect(versions.has("activemodel")).toBe(false);
  });

  it("reads a lock written on Windows", () => {
    const { dependencies, versions } = readGemfileLock(
      LOCK.replaceAll("\n", "\r\n"),
    );
    expect(dependencies).toContain("activerecord");
    expect(versions.get("activerecord")).toBe("7.2.3.1");
  });
});

describe("whether a locked version reaches another", () => {
  it.each([
    ["6.1.7.10", "7.2", false],
    ["7.1.5", "7.2", false],
    ["7.2.0.beta1", "7.2", true],
    ["7.2.3.1", "7.2", true],
    ["8.0.5", "7.2", true],
    ["10.0.0", "7.2", true],
    ["7", "7.2", false],
  ])("%s against %s is %s", (locked, from, reaches) => {
    expect(versionReaches(locked, from)).toBe(reaches);
  });

  it("can't say for a version written without numbers", () => {
    expect(versionReaches("edge", "7.2")).toBeNull();
  });
});
