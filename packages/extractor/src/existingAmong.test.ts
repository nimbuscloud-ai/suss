import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { existingAmong } from "./existingAmong.js";

describe("existingAmong", () => {
  let dir = "";
  const at = (name: string) => `${dir}/${name}`;

  beforeAll(() => {
    dir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "existing-among-")),
    );
    fs.writeFileSync(at("sizes.ts"), "");
    fs.mkdirSync(at("colors.ts"));
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    ["a file", ["sizes.ts"], ["sizes.ts"]],
    ["the same file twice", ["sizes.ts", "sizes.ts"], ["sizes.ts"]],
    ["a name nothing has", ["sizes.tsx"], []],
    ["a folder where a file was looked for", ["colors.ts"], []],
    ["a folder", ["colors.ts/", "sizes/"], ["colors.ts/"]],
    ["a file where a folder was looked for", ["sizes.ts/"], []],
    ["a path in a folder that isn't there", ["none/sizes.ts"], []],
  ])("given %s", (_name, asked, found) => {
    expect(existingAmong(asked.map(at))).toEqual(found.map(at));
  });

  it("agrees with the disk about a name in another case", () => {
    const asked = at("Sizes.ts");
    expect(existingAmong([asked])).toEqual(fs.existsSync(asked) ? [asked] : []);
  });
});
