/**
 * One server and the same client in TypeScript, Python and Ruby, read end
 * to end. The server sends an error body with a message and nothing else,
 * and a page that's null after the last one. A client that tests a field
 * before it reads it copes with both. One that reads the field first, or
 * where the test says it's missing, or that throws without it, doesn't. A
 * test of a name says nothing about the value the name gets later.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { quietly } from "./__fixtures__/quietly.js";

import type { Finding } from "@suss/behavioral-ir";

const TSCONFIG = JSON.stringify({
  compilerOptions: {
    target: "ES2022",
    module: "NodeNext",
    moduleResolution: "NodeNext",
    lib: ["ES2022", "DOM"],
    strict: true,
  },
  include: ["src"],
});

const SERVER = `
  import express from "express";

  const app = express();

  app.post("/orders", (req, res) => {
    if (!req.body) {
      res.status(400).json({ message: "No body." });
      return;
    }
    res.status(201).json({ ok: true });
  });

  app.get("/events", (req, res) => {
    res.status(200).json({ page: req.query.last ? null : { next: "b" } });
  });
`;

const TYPESCRIPT = `
  export async function testsFirst(show: (text: string) => void) {
    const response = await fetch("/orders", { method: "POST" });
    if (response.status === 400) {
      const data = await response.json();
      let message = "Failed.";
      const error = data?.error;
      if (typeof error === "string") {
        message = error;
      } else if (typeof error?.message === "string") {
        message = error.message;
      } else if (typeof data?.message === "string") {
        message = data.message;
      }
      show(message);
    }
  }

  export async function neverTests(show: (text: string) => void) {
    const response = await fetch("/orders", { method: "POST" });
    if (response.status === 400) {
      const data = await response.json();
      show(data.error);
    }
  }

  export async function readsWhereMissing(show: (text: string) => void) {
    const response = await fetch("/orders", { method: "POST" });
    if (response.status === 400) {
      const data = await response.json();
      let message = "Failed.";
      if (data.error === undefined) {
        message = data.error.message;
      }
      show(message);
    }
  }

  export async function throwsWithout(show: (text: string) => void) {
    const response = await fetch("/orders", { method: "POST" });
    if (response.status === 201) {
      const data = await response.json();
      if (!data.order) {
        throw new Error("No order.");
      }
      show(data.order.id);
    }
  }

  export async function throwsEitherWay() {
    const response = await fetch("/orders", { method: "POST" });
    if (response.status === 400) {
      const data = await response.json();
      if (!data.error) {
        throw new Error("Failed.");
      }
      throw new Error(data.error.message);
    }
  }

  export async function readsNextValue(show: (text: string) => void) {
    const response = await fetch("/orders", { method: "POST" });
    if (response.status === 400) {
      const data = await response.json();
      let reason = data.message;
      if (!reason) {
        return;
      }
      reason = data.detail;
      show(reason.text);
    }
  }

  export async function testsNextValue(show: (text: string) => void) {
    const response = await fetch("/orders", { method: "POST" });
    if (response.status === 400) {
      const data = await response.json();
      let reason = data.message;
      show(reason);
      reason = data.detail;
      if (reason) {
        show(reason.text);
      }
    }
  }

  export async function testsPage(show: (text: string) => void) {
    const response = await fetch("/events");
    if (response.status === 200) {
      const page = (await response.json()).page;
      let next = "none";
      if (page) {
        next = page.next;
      }
      show(next);
    }
  }

  export async function testsPageTooLate(show: (text: string) => void) {
    const response = await fetch("/events");
    if (response.status === 200) {
      const page = (await response.json()).page;
      show(page.next);
      if (page) {
        show("more");
      }
    }
  }
`;

const PYTHON = `
import requests

BASE = "http://orders"


def tests_first(show):
    response = requests.post(f"{BASE}/orders")
    if response.status_code == 400:
        data = response.json()
        message = "Failed."
        error = data.get("error")
        if isinstance(error, str):
            message = error
        elif isinstance(error, dict):
            message = error["message"]
        elif "message" in data:
            message = data["message"]
        show(message)


def never_tests(show):
    response = requests.post(f"{BASE}/orders")
    if response.status_code == 400:
        data = response.json()
        show(data["error"])


def reads_where_missing(show):
    response = requests.post(f"{BASE}/orders")
    if response.status_code == 400:
        data = response.json()
        message = "Failed."
        if "error" not in data:
            message = data["error"]["message"]
        show(message)


def throws_without(show):
    response = requests.post(f"{BASE}/orders")
    if response.status_code == 201:
        order = response.json().get("order")
        if order is None:
            raise ValueError("No order.")
        show(order["id"])


def throws_either_way():
    response = requests.post(f"{BASE}/orders")
    if response.status_code == 400:
        data = response.json()
        if "error" not in data:
            raise ValueError("Failed.")
        raise ValueError(data["error"]["message"])


def reads_next_value(show):
    response = requests.post(f"{BASE}/orders")
    if response.status_code == 400:
        data = response.json()
        reason = data.get("message")
        if not reason:
            return
        reason = data.get("detail")
        show(reason["text"])


def tests_next_value(show):
    response = requests.post(f"{BASE}/orders")
    if response.status_code == 400:
        data = response.json()
        reason = data["message"]
        show(reason)
        reason = data.get("detail")
        if reason:
            show(reason["text"])


def tests_page(show):
    response = requests.get(f"{BASE}/events")
    if response.status_code == 200:
        page = response.json()["page"]
        following = "none"
        if page:
            following = page["next"]
        show(following)


def tests_page_too_late(show):
    response = requests.get(f"{BASE}/events")
    if response.status_code == 200:
        page = response.json()["page"]
        show(page["next"])
        if page:
            show("more")
`;

const RUBY = `
require "faraday"
require "json"

class OrdersClient
  BASE = "http://orders"

  def tests_first
    response = Faraday.post("#{BASE}/orders")
    if response.status == 400
      data = JSON.parse(response.body)
      message = "Failed."
      error = data["error"]
      if error.is_a?(String)
        message = error
      elsif error.is_a?(Hash)
        message = error["message"]
      elsif data.key?("message")
        message = data["message"]
      end
      show(message)
    end
  end

  def never_tests
    response = Faraday.post("#{BASE}/orders")
    if response.status == 400
      data = JSON.parse(response.body)
      show(data["error"])
    end
  end

  def reads_where_missing
    response = Faraday.post("#{BASE}/orders")
    if response.status == 400
      data = JSON.parse(response.body)
      message = "Failed."
      unless data.key?("error")
        message = data["error"]["message"]
      end
      show(message)
    end
  end

  def throws_without
    response = Faraday.post("#{BASE}/orders")
    if response.status == 201
      order = JSON.parse(response.body)["order"]
      raise ArgumentError, "No order." if order.nil?
      show(order["id"])
    end
  end

  def throws_either_way
    response = Faraday.post("#{BASE}/orders")
    if response.status == 400
      data = JSON.parse(response.body)
      raise ArgumentError, "Failed." unless data["error"]
      raise ArgumentError, data["error"]["message"]
    end
  end

  def reads_next_value
    response = Faraday.post("#{BASE}/orders")
    if response.status == 400
      data = JSON.parse(response.body)
      reason = data["message"]
      return unless reason
      reason = data["detail"]
      show(reason["text"])
    end
  end

  def tests_next_value
    response = Faraday.post("#{BASE}/orders")
    if response.status == 400
      data = JSON.parse(response.body)
      reason = data["message"]
      show(reason)
      reason = data["detail"]
      show(reason["text"]) if reason
    end
  end

  def tests_page
    response = Faraday.get("#{BASE}/events")
    if response.status == 200
      page = JSON.parse(response.body)["page"]
      following = "none"
      following = page["next"] if page
      show(following)
    end
  end

  def tests_page_too_late
    response = Faraday.get("#{BASE}/events")
    if response.status == 200
      page = JSON.parse(response.body)["page"]
      show(page["next"])
      show("more") if page
    end
  end
end
`;

let root: string;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-tested-fields-"));
  const files = {
    "server/tsconfig.json": TSCONFIG,
    "server/src/server.ts": SERVER,
    "typescript/tsconfig.json": TSCONFIG,
    "typescript/src/client.ts": TYPESCRIPT,
    "python/client.py": PYTHON,
    "ruby/client.rb": RUBY,
  };
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const typescript = (pack: string, folder: string): string[] => [
  "-p",
  path.join(root, folder, "tsconfig.json"),
  "-f",
  pack,
];

const CLIENTS = [
  { language: "typescript", extract: () => typescript("fetch", "typescript") },
  {
    language: "python",
    extract: () => ["--lang", "python", "-f", "requests"],
  },
  { language: "ruby", extract: () => ["--lang", "ruby", "-f", "faraday"] },
];

/** `tests_first` for `testsFirst`, so one list of names covers the three clients. */
const snakeCase = (name: string): string =>
  name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

/** What a check of this client against the server says about reads, by the function that makes them. */
async function misreadsOf(
  language: string,
  extract: string[],
): Promise<Record<string, string>> {
  const out = path.join(root, `out-${language}`);
  fs.mkdirSync(out);
  const runs = [
    { folder: "server", options: typescript("express", "server") },
    { folder: language, options: extract },
  ];
  for (const { folder, options } of runs) {
    const code = await quietly([
      "extract",
      ...options,
      "--dir",
      path.join(root, folder),
      "--no-cache",
      "-o",
      path.join(out, `${folder}.json`),
    ]);
    expect(code).toBe(0);
  }
  const report = path.join(root, `check-${language}.json`);
  await quietly(["check", "--dir", out, "--json", "-o", report]);
  const { findings } = JSON.parse(fs.readFileSync(report, "utf8")) as {
    findings: Finding[];
  };
  return Object.fromEntries(
    findings
      .filter(({ kind }) => kind === "misreadProviderResponse")
      .map(({ consumer, severity, confidence }) => [
        snakeCase(consumer.summary.split(/::|[.#]/).at(-1) ?? ""),
        `${severity}, ${confidence?.level ?? "high"} confidence`,
      ]),
  );
}

describe("a field the client tests before it reads it", () => {
  it.each(CLIENTS)(
    "gets no finding from a $language client, and an untested one does",
    async ({ language, extract }) => {
      expect(await misreadsOf(language, extract())).toEqual({
        never_tests: "error, high confidence",
        reads_where_missing: "error, high confidence",
        reads_next_value: "error, high confidence",
        throws_without: "error, high confidence",
        tests_page_too_late: "error, low confidence",
      });
    },
  );
});
