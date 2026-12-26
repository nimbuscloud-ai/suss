import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { packSides } from "@suss/ir-core";

import { builtinDeclarations } from "./extract.js";
import { languageOfEcosystem } from "./language.js";
import { firstServingFile, packsUsedIn } from "./libraryUse.js";

import type { Language } from "./language.js";
import type { NamedPack } from "./libraryUse.js";

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-library-use-"));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function fileWith(text: string, name = "source"): string {
  const file = path.join(root, name);
  fs.writeFileSync(file, text);
  return file;
}

async function packsNamed(...names: string[]): Promise<NamedPack[]> {
  return (await builtinDeclarations()).filter(({ name }) =>
    names.includes(name),
  );
}

describe("whether a file uses a library", () => {
  it.each<[Language, string, string, boolean]>([
    ["typescript", "express", 'import express from "express";', true],
    ["typescript", "express", 'import { Router } from "express";', true],
    ["typescript", "express", "const express = require('express');", true],
    ["typescript", "express", 'const e = require( "express" );', true],
    ["typescript", "express", 'const e = await import("express");', true],
    ["typescript", "express", 'export * from "express";', true],
    ["typescript", "hono", 'import { cors } from "hono/cors";', true],
    ["typescript", "express", 'import helmet from "express-helmet";', false],
    ["typescript", "express", 'const kind = "express";', false],
    ["typescript", "express", 'import {\n  Router,\n} from "express";', true],
    ["typescript", "express", 'const e = require(\n  "express"\n);', true],
    [
      "typescript",
      "express",
      '/**\n * @param {typeof import("express")} library\n */',
      false,
    ],
    ["typescript", "express", '/** @type {typeof import("express")} */', false],
    ["typescript", "express", '// const e = require("express");', false],
    ["python", "fastapi", "from fastapi import FastAPI", true],
    ["python", "fastapi", "    import fastapi", true],
    ["python", "fastapi", "from fastapi.routing import APIRouter", true],
    ["python", "flask-restx", "from flask_restx import Resource", true],
    ["python", "fastapi", "from fastapi_users import UserManager", false],
    ["python", "fastapi", "# from fastapi", false],
    ["ruby", "faraday", 'require "faraday"', true],
    ["ruby", "faraday", 'require "faraday/retry"', true],
    ["ruby", "faraday", "Faraday.get(url)", true],
    ["ruby", "faraday", "class FaradayClient", false],
    ["go", "gin", 'import "github.com/gin-gonic/gin"', true],
    ["go", "gin", 'import (\n\tg "github.com/gin-gonic/gin"\n)', true],
    ["go", "gin", 'import "github.com/gin-gonic/gin/binding"', true],
    ["go", "chi", 'import "github.com/go-chi/chi/v5"', true],
    ["go", "gin", 'import "github.com/gin-gonic/ginext"', false],
    ["go", "gin", '// import "github.com/gin-gonic/gin"', false],
    ["go", "gin", 'kind := "github.com/gin-gonic/gin"', false],
  ])("%s, the %s pack: %s", async (language, pack, text, uses) => {
    const used = packsUsedIn(
      [fileWith(text)],
      language,
      await packsNamed(pack),
    );

    expect([...used]).toEqual(uses ? [pack] : []);
  });
});

const PAGE = "export default function Page() {\n  return null;\n}";

/** For each pack that reads routes: files that serve requests, and files beside them that don't. */
const SERVING: Record<
  string,
  { language: Language; serves: string[]; not: string[] }
> = {
  express: {
    language: "typescript",
    serves: ['const express = require("express");\nexpress().get("/a", one);'],
    not: ['fetch("/orders").then(show);'],
  },
  fastify: {
    language: "typescript",
    serves: ['import Fastify from "fastify";'],
    not: ['import { api } from "./api";'],
  },
  hono: {
    language: "typescript",
    serves: ['import { Hono } from "hono";'],
    not: ["document.title = 'Shop';"],
  },
  "nestjs-rest": {
    language: "typescript",
    serves: ['import { Controller, Get } from "@nestjs/common";'],
    not: ["export class Order {}"],
  },
  nextjs: {
    language: "typescript",
    serves: [
      "export async function GET() {\n  return Response.json([]);\n}",
      "export const POST = withAuth(async () => {});",
      "export default function handler(req, res) {\n  res.status(200).json([]);\n}",
    ],
    not: [`import Link from "next/link";\n${PAGE}`],
  },
  "react-router": {
    language: "typescript",
    serves: [
      "export async function loader() {\n  return [];\n}",
      "export const action = async () => {};",
    ],
    not: [`import { Link } from "react-router";\n${PAGE}`],
  },
  "ts-rest": {
    language: "typescript",
    serves: ['import { createExpressEndpoints } from "@ts-rest/express";'],
    not: ['import { initClient } from "@ts-rest/core";'],
  },
  "aws-lambda": {
    language: "typescript",
    serves: [
      "exports.handler = async (event) => ({ statusCode: 200 });",
      "export const handler = async () => ({ statusCode: 200 });",
      "const read = (event) => event.pathParameters.id;\nexport async function ordersHandler(event) {\n  return respond(read(event));\n}",
    ],
    not: [
      'import type { SQSEvent } from "aws-lambda";',
      "const handler = 1;",
      "export const handler = async (event) => build(event.sourceCode);",
      "export const statusOf = () => ({ statusCode: 200 });",
    ],
  },
  "cloudflare-workers": {
    language: "typescript",
    serves: [
      "export default {\n  async fetch(request, env) {\n    return new Response();\n  },\n};",
    ],
    not: ["export default { plugins: [] };"],
  },
  fastapi: {
    language: "python",
    serves: ["from fastapi import APIRouter"],
    not: ["import requests"],
  },
  "flask-restx": {
    language: "python",
    serves: ["from flask_restx import Resource"],
    not: ["import requests"],
  },
  rails: {
    language: "ruby",
    serves: [
      "Rails.application.routes.draw do\nend",
      "class OrdersController < ApplicationController\nend",
      "class ApplicationController < ActionController::API\nend",
    ],
    not: ['Rails.logger.info("ready")', "class Order < ApplicationRecord\nend"],
  },
  gin: {
    language: "go",
    serves: ['import "github.com/gin-gonic/gin"'],
    not: ['import "net/http"'],
  },
  chi: {
    language: "go",
    serves: [
      'import (\n\t"net/http"\n\n\t"github.com/go-chi/chi/v5"\n)',
      'import "github.com/go-chi/chi"',
    ],
    not: ['import "net/http"'],
  },
  "gorilla-mux": {
    language: "go",
    serves: ['import "github.com/gorilla/mux"'],
    not: ['import "github.com/gorilla/sessions"'],
  },
  axum: {
    language: "rust",
    serves: [
      "use axum::{routing::get, Router};",
      "pub use axum;",
      'fn app() -> axum::Router {\n    axum::Router::new().route("/a", axum::routing::get(a))\n}',
    ],
    not: [
      "use axum_extra::extract::Form;",
      "// It used to be axum::Router.",
      "use crate::axum::Reply;",
    ],
  },
};

describe("whether a file serves requests", () => {
  it("is asked of every pack that reads routes from an app's own files, in a language the CLI runs", async () => {
    const serving = (await builtinDeclarations()).filter(
      ({ declares }) =>
        declares.dependencies.some(
          ({ ecosystem }) => languageOfEcosystem(ecosystem) !== null,
        ) &&
        packSides(declares).some(
          (side) => side.semantics === "rest" && side.role === "provider",
        ),
    );

    expect(serving.map(({ name }) => name).sort()).toEqual(
      Object.keys(SERVING).sort(),
    );
  });

  it.each(Object.entries(SERVING))(
    "tells for the %s pack",
    async (name, { language, serves, not }) => {
      const packs = await packsNamed(name);
      const served = (text: string): string | null =>
        firstServingFile([fileWith(text)], language, packs)?.pack ?? null;

      expect(serves.map(served)).toEqual(serves.map(() => name));
      expect(not.map(served)).toEqual(not.map(() => null));
    },
  );

  it("takes the first file that does, and skips one too large to have been written by hand", async () => {
    const bundle = fileWith(
      `var e=require("express");${"x".repeat(600 * 1024)}`,
      "bundle.js",
    );
    const script = fileWith("console.log(1);", "script.js");
    const server = fileWith('require("express")();', "server.js");

    expect(
      firstServingFile(
        [bundle, script, server],
        "typescript",
        await packsNamed("express", "hono"),
      ),
    ).toEqual({ pack: "express", file: server });
  });

  it.each([
    "/** @import { FastifyInstance } from 'fastify' */",
    "/**\n * @import { FastifyPluginAsync } from 'fastify'\n */",
    "/**\n * @import {\n *   FastifyInstance,\n * } from 'fastify'\n */",
    '/** @param {ReturnType<typeof import("fastify")>} app */',
    '/** @type {typeof import("fastify")} */',
  ])(
    "takes a file that only has a type of the library when no other shows more: %s",
    async (comment) => {
      const packs = await packsNamed("fastify");
      const plugin = fileWith(
        `${comment}\nexport default async function app(app) {}`,
        "plugin.js",
      );
      const server = fileWith('import Fastify from "fastify";', "server.js");

      expect(firstServingFile([plugin], "typescript", packs)?.file).toBe(
        plugin,
      );
      expect(
        firstServingFile([plugin, server], "typescript", packs)?.file,
      ).toBe(server);
    },
  );

  it("doesn't take a file for a server because a comment has an import in it", async () => {
    const file = fileWith(
      '// const app = require("fastify")();\n/** @import before use. */\n// from "fastify"',
    );

    expect(
      firstServingFile([file], "typescript", await packsNamed("fastify")),
    ).toBeNull();
  });

  it("doesn't take a client for a server", async () => {
    const file = fileWith('import axios from "axios";');

    expect(
      firstServingFile([file], "typescript", await packsNamed("axios")),
    ).toBeNull();
  });
});
