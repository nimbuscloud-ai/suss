import express from "express";
import { PATHS } from "path-defs";

import type { Express } from "express";

function addPage(app: Express, name: string) {
  app.get(`/pages${name}`, (_req, res) => {
    res.json({ page: name });
  });
}

const settings = {
  base: process.env.MOUNT_BASE as string,
};

export function createApp() {
  const app = express();

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  // helper-builds-path: two callers pass different suffixes.
  addPage(app, "/home");
  addPage(app, "/about");

  // path-from-missing-package: path constant imported from an external package.
  app.post(PATHS.reports, (_req, res) => {
    res.json({ reports: [] });
  });

  // prefix-from-environment: router mounted at a prefix from an environment variable.
  const mounted = express.Router();
  mounted.get("/items", (_req, res) => {
    res.json({ items: [] });
  });
  app.use(settings.base, mounted);

  // environment-in-call: route matched when AREA is "sales/eu".
  app.get("/api/sales/eu/orders", (_req, res) => {
    res.json({ orders: [] });
  });

  // environment-by-key: route matched when REGION is "west".
  app.get("/by-key/west/stock", (_req, res) => {
    res.json({ stock: [] });
  });

  // environment-default-taken-apart: deployment sets TENANT to "emea", not the default "sales".
  app.get("/taken-apart/emea/orders", (_req, res) => {
    res.json({ orders: [] });
  });

  return app;
}
