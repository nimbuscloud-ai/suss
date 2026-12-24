/**
 * Starts every form on one port, to record what Express sends. A request
 * for /plain/0/orders goes to the first app that plain builds, as
 * /orders. suss doesn't read this file.
 */

const fs = require("node:fs");
const http = require("node:http");
const Module = require("node:module");
const path = require("node:path");

const express = require("express");

let built = [];

// A form returns its first app only, so every app is noted where it's built.
const init = express.application.init;
express.application.init = function () {
  built.push(this);
  return init.call(this);
};

/** What the forms get for a package that suss can't read. It serves /notes, whether it's given the app or makes a handler. */
function handlers(target) {
  if (typeof target?.get === "function") {
    target.get("/notes", (_req, res) => res.status(200).end());
    return target;
  }

  return (req, res, next) =>
    req.originalUrl === "/notes" ? res.status(200).end() : next();
}

const load = Module._load;
Module._load = function (id, ...rest) {
  return id === "lib-of-handlers" ? handlers : load.call(this, id, ...rest);
};

async function appsOf(form) {
  const file = ["server.js", "server.mjs"]
    .map((name) => path.join(__dirname, form, name))
    .find((one) => fs.existsSync(one));
  const { default: setup } = await import(file);
  built = [];
  await setup({ kind: "pages" });
  return built;
}

async function main() {
  const forms = fs
    .readdirSync(__dirname, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== "node_modules")
    .map((entry) => entry.name);
  const apps = new Map();
  for (const form of forms) {
    apps.set(form, await appsOf(form));
  }

  http
    .createServer((req, res) => {
      const [, form, place, ...rest] = req.url.split("/");
      req.url = `/${rest.join("/")}`;
      apps.get(form)[Number(place)](req, res);
    })
    .listen(Number(process.env.PORT), "127.0.0.1");
}

main();
