import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { filesIn, rubyFilesUnder } from "./folders.js";

describe("the folders of a Rails app", () => {
  let app = "";
  const at = (name: string) => path.join(app, name);

  beforeAll(() => {
    app = fs.mkdtempSync(path.join(os.tmpdir(), "suss-rails-folders-"));
    fs.mkdirSync(at("config/routes"), { recursive: true });
    fs.writeFileSync(at("config/routes/admin.rb"), "");
    fs.writeFileSync(at("config/database.yml"), "");
    fs.symlinkSync(at("config/routes/admin.rb"), at("config/linked.rb"));
    fs.symlinkSync(at("config/routes"), at("config/folder.rb"));
    fs.symlinkSync(at("config/gone.rb"), at("config/dangling.rb"));
  });

  afterAll(() => {
    fs.rmSync(app, { recursive: true, force: true });
  });

  it("lists a link to a file, and leaves out a link to a folder or to nothing", () => {
    expect(filesIn(at("config"), ".rb")).toEqual([at("config/linked.rb")]);
  });

  it("finds the Ruby files in the folders below", () => {
    expect(rubyFilesUnder(at("config"))).toEqual([
      at("config/linked.rb"),
      at("config/routes/admin.rb"),
    ]);
  });

  it("finds nothing in a folder that isn't there", () => {
    expect(rubyFilesUnder(at("lib"))).toEqual([]);
  });
});
