/**
 * Starts every form on one port, to record what Hono sends. A request for
 * /app-subclass/0/orders goes to the app of app-subclass, as /orders. suss
 * doesn't read this file.
 */

import fs from "node:fs";
import path from "node:path";

import { serve } from "@hono/node-server";

import type { Hono } from "hono";

const apps = new Map<string, Hono>();
for (const file of fs.globSync("*/server.ts", { cwd: import.meta.dirname })) {
  const { app } = await import(path.join(import.meta.dirname, file));
  apps.set(path.dirname(file), app);
}

serve({
  port: Number(process.env.PORT),
  hostname: "127.0.0.1",
  fetch(request) {
    const url = new URL(request.url);
    const [, form = "", , ...rest] = url.pathname.split("/");
    url.pathname = `/${rest.join("/")}`;
    const app = apps.get(form);
    if (app === undefined) {
      return new Response("no such form", { status: 404 });
    }

    return app.fetch(new Request(url, request));
  },
});
