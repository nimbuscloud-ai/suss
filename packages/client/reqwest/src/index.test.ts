import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { discoverRustProject, extractRustProject } from "@suss/adapter-rust";
import { bindingIs, formatCondition } from "@suss/behavioral-ir";

import { reqwestClient } from "./index.js";

import type { BehavioralSummary, Transition } from "@suss/behavioral-ir";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const MANIFEST = [
  "[package]",
  'name = "app"',
  'version = "0.1.0"',
  'edition = "2021"',
  "[dependencies]",
  'reqwest = { version = "0.12", features = ["blocking", "json"] }',
  'reqwest-middleware = "0.4"',
  'serde = "1"',
  "",
].join("\n");

const USES = [
  "use reqwest::{header, multipart, Client, Method, StatusCode};",
  "use serde::{Deserialize, Serialize};",
  "#[derive(Deserialize, Serialize)]",
  "struct Order { id: u32, total: f64, note: Option<String> }",
];

async function clientsIn(
  ...lines: readonly string[]
): Promise<BehavioralSummary[]> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-reqwest-"));
  roots.push(root);
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "Cargo.toml"), MANIFEST);
  fs.writeFileSync(
    path.join(root, "src", "main.rs"),
    [...USES, ...lines, ""].join("\n"),
  );
  const { summaries } = await extractRustProject({
    project: discoverRustProject(root),
    packs: [reqwestClient()],
  });
  return summaries;
}

/** The route a client calls, with a `?` for a part suss couldn't settle. */
function routeOf({ identity }: BehavioralSummary): string {
  const binding = identity.boundaryBinding;
  return binding !== null && bindingIs(binding, "rest")
    ? `${binding.semantics.method ?? "?"} ${binding.semantics.path ?? "?"}`
    : "no route";
}

/** How a path of a client ends, after what it takes to get there. */
function pathOf({ conditions, output }: Transition): string {
  const ends = output.type === "throw" ? "fails" : "returns";
  const tests = conditions.map((one) =>
    formatCondition(one).replace(/http\.get\(.*\)\.await/, "send"),
  );
  return `${tests.join(" and ")}: ${ends}`;
}

describe("the requests of a reqwest client", () => {
  it("are read from every way to have a client", async () => {
    const summaries = await clientsIn(
      "struct Shop { http: Client, base: String }",
      "impl Shop {",
      "    fn new() -> Self { Shop { http: Client::new(), base: String::new() } }",
      '    async fn field(&self) { self.http.get("https://shop.example.com/field").send().await; }',
      "}",
      'async fn borrowed(http: &Client) { http.get("https://shop.example.com/borrowed").send().await; }',
      'async fn made() { Client::new().get("https://shop.example.com/made").send().await; }',
      "async fn built() {",
      "    let http = Client::builder().timeout(LIMIT).build().unwrap();",
      '    http.get("https://shop.example.com/built").send().await;',
      "}",
      "fn blocking() {",
      "    let http = reqwest::blocking::Client::new();",
      '    http.get("https://shop.example.com/blocking").send();',
      "}",
      "async fn retried(http: &reqwest_middleware::ClientWithMiddleware) {",
      '    http.get("https://shop.example.com/retried").send().await;',
      "}",
      'async fn short() { reqwest::get("https://shop.example.com/short").await; }',
      'fn short_blocking() { reqwest::blocking::get("https://shop.example.com/short-blocking"); }',
    );

    expect(summaries.map(routeOf)).toEqual([
      "GET /field",
      "GET /borrowed",
      "GET /made",
      "GET /built",
      "GET /blocking",
      "GET /retried",
      "GET /short",
      "GET /short-blocking",
    ]);
    expect(summaries.map(({ kind }) => kind)).toEqual(
      summaries.map(() => "client"),
    );
  });

  it("have the method of the call, or the one `request` is given", async () => {
    const summaries = await clientsIn(
      "async fn all(http: &Client, method: Method) {",
      '    http.post("https://shop.example.com/a").send().await;',
      '    http.put("https://shop.example.com/b").send().await;',
      '    http.patch("https://shop.example.com/c").send().await;',
      '    http.delete("https://shop.example.com/d").send().await;',
      '    http.head("https://shop.example.com/e").send().await;',
      '    http.request(Method::OPTIONS, "https://shop.example.com/f").send().await;',
      '    http.request(method, "https://shop.example.com/g").send().await;',
      "}",
    );

    expect(summaries.map(routeOf)).toEqual([
      "POST /a",
      "PUT /b",
      "PATCH /c",
      "DELETE /d",
      "HEAD /e",
      "OPTIONS /f",
      "? /g",
    ]);
  });

  it("have the path of the URL, whoever puts it together", async () => {
    const summaries = await clientsIn(
      "struct Shop { http: Client, base: String }",
      "impl Shop {",
      '    fn url(&self, path: &str) -> String { format!("{}/v1/{}", self.base, path) }',
      '    async fn joined(&self) { self.http.get(self.url("orders")).send().await; }',
      "    async fn formatted(&self, id: u32) {",
      '        self.http.get(format!("{}/orders/{id}/lines?full=1", self.base)).send().await;',
      "    }",
      "    async fn given(&self, url: &str) { self.http.get(url).send().await; }",
      "}",
    );

    expect(summaries.map(routeOf)).toEqual([
      "GET {base}/v1/orders",
      "GET {base}/orders/{id}/lines",
      "GET ?",
    ]);
  });

  it("aren't in a function that builds a request and sends nothing", async () => {
    const summaries = await clientsIn(
      'fn built(http: &Client) { http.get("https://shop.example.com/orders").header("x", "y"); }',
    );

    expect(summaries.map(routeOf)).toEqual([]);
  });
});

describe("what a reqwest client does with the response", () => {
  it("is a path for each status it tests, and the fields it takes from the body", async () => {
    const [client] = await clientsIn(
      "async fn fetch(http: &Client, id: u32) -> Result<Option<Order>, reqwest::Error> {",
      '    let resp = http.get(format!("https://shop.example.com/orders/{id}")).send().await?;',
      "    if resp.status() == StatusCode::NOT_FOUND {",
      "        return Ok(None);",
      "    }",
      "    Ok(Some(resp.error_for_status()?.json().await?))",
      "}",
    );

    expect(client?.transitions.map(pathOf)).toEqual([
      "send failed: fails",
      "!(send failed) and resp().status === 404: returns",
      "!(send failed) and !(resp().status === 404) and !(resp().status <= 399): fails",
      "!(send failed) and !(resp().status === 404) and resp().status <= 399 and resp.error_for_status()?.json().await failed: fails",
      "!(send failed) and !(resp().status === 404) and resp().status <= 399 and !(resp.error_for_status()?.json().await failed): returns",
    ]);
    expect(
      client?.transitions.map(({ expectedInput }) =>
        expectedInput === null || expectedInput === undefined
          ? null
          : expectedInput,
      ),
    ).toMatchObject([
      null,
      null,
      null,
      null,
      {
        type: "record",
        properties: {
          json: {
            type: "record",
            properties: { id: {}, total: {}, note: { type: "union" } },
          },
        },
      },
    ]);
  });

  it("is read in full when a test asks only whether a call failed, and in part when suss can't read the test", async () => {
    const SEND = 'http.get("https://shop.example.com/orders").send().await';
    const levelOf = async (...body: readonly string[]) => {
      const [client] = await clientsIn(
        "async fn fetch(http: &Client) -> Result<u32, reqwest::Error> {",
        ...body,
        "}",
      );
      return client?.confidence.level;
    };

    expect(await levelOf(`    ${SEND}?;`, "    Ok(1)")).toBe("high");
    expect(
      await levelOf(`    match ${SEND} { Ok(_) => Ok(1), Err(e) => Err(e) }`),
    ).toBe("high");
    expect(
      await levelOf(
        `    let Ok(resp) = ${SEND} else { return Ok(0) };`,
        "    Ok(1)",
      ),
    ).toBe("high");
    expect(
      await levelOf(
        `    let resp = ${SEND};`,
        "    if expected(&resp) { return Ok(0); }",
        "    Ok(1)",
      ),
    ).toBe("low");
  });
});
