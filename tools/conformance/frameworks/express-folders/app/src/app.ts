import fs from "node:fs";
import { readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import express from "express";

import type { Express } from "express";

export const app = express();

const here = path.dirname(fileURLToPath(import.meta.url));

// Each file has a router, which gets the file's name as its prefix.
const named = path.join(here, "named");
for (const file of fs.readdirSync(named)) {
  const { default: router } = await import(path.join(named, file));
  app.use(`/named/${path.parse(file).name}`, router);
}

// Each file has a function that adds its routes to the app.
const given = (await readdir(path.join(here, "given"))).filter(
  (file) => file.endsWith(".ts") && !file.startsWith("_"),
);
await Promise.all(
  given.map(async (file) => {
    const loaded = await import(
      pathToFileURL(path.join(here, "given", file)).href
    );
    loaded.register(app);
  }),
);

// Each folder below is a part of the path.
async function loadArea(folder: string, prefix: string): Promise<void> {
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const at = path.join(folder, entry.name);
    if (entry.isDirectory()) {
      await loadArea(at, `${prefix}/${entry.name}`);
      continue;
    }
    app.use(prefix, (await import(at)).router);
  }
}
await loadArea(path.resolve(here, "areas"), "/areas");

// Each file has a class with a method that adds its routes.
interface Section {
  mount(app: Express): void;
}
for (const file of fs.readdirSync(new URL("./made/", import.meta.url))) {
  const { default: Made } = await import(`./made/${file}`);
  const section: Section = new Made();
  section.mount(app);
}

// CommonJS files, found by a pattern.
const require = createRequire(import.meta.url);
for (const file of fs.globSync("older/*.cjs", { cwd: here })) {
  require(`./${file}`)(app);
}

// Each file says where its router goes.
for (const file of fs.readdirSync(path.join(here, "moved"))) {
  const moved = await import(`./moved/${file}`);
  app.use(moved.base, moved.router);
}

// Only the deployment knows which folder this is.
const away = process.env.AWAY_FOLDER;
if (away !== undefined) {
  for (const file of fs.readdirSync(path.join(here, away))) {
    const { register } = await import(path.join(here, away, file));
    register(app);
  }
}
