import { afterAll, describe, expect, it } from "vitest";

import { bindingIs, formatCondition } from "@suss/behavioral-ir";

import {
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";
import { RELAY } from "../__fixtures__/relayClient.js";
import { lines } from "../__fixtures__/rustProject.js";
import { rustClientUnits } from "./clientUnits.js";

import type { TypeShape } from "@suss/behavioral-ir";
import type { RawBranch, RawCodeStructure } from "@suss/extractor";

afterAll(removePackProjects);

const SHAPES = [
  "use serde::Deserialize;",
  "#[derive(Deserialize)]",
  "struct Order { id: u32, total: f64, note: Option<String> }",
  "enum Fault { Missing, Refused }",
];

async function unitsOf(...source: string[]): Promise<RawCodeStructure[]> {
  const at = await packProject(
    { "src/main.rs": lines(...SHAPES, ...source) },
    {},
    {},
    [RELAY],
  );
  const run = { db: at.db, read: at.read };
  return at.files().flatMap((file) => rustClientUnits(file, [RELAY], run));
}

/** A unit as the function's path and the request it makes. */
function request({ identity, boundaryBinding }: RawCodeStructure): string {
  const semantics =
    boundaryBinding !== null &&
    boundaryBinding !== undefined &&
    bindingIs(boundaryBinding, "rest")
      ? boundaryBinding.semantics
      : null;
  return `${(identity.exportPath ?? []).join(".")} ${semantics?.method ?? "?"} ${semantics?.path ?? "?"}`;
}

/** A branch as what it ends in, and each condition the way the checker sees it. */
function shown({ terminal, conditions }: RawBranch): string {
  const tests = conditions.map(({ structured, polarity, sourceText }) => {
    const read =
      structured === null ? `(${sourceText})` : formatCondition(structured);
    const short = read.replace(/relay::get\("[^"]*"\)\.await/, "sent");
    const joined = / (&&|\|\|) /.test(short) ? `(${short})` : short;
    return polarity === "negative" ? `not ${joined}` : short;
  });
  return [
    terminal.exceptionType === null
      ? terminal.kind
      : `${terminal.kind} ${terminal.exceptionType}`,
    ...tests,
  ].join(" | ");
}

/** The fields of the body a branch reads, with a `?` after one it can do without. */
function readOn({ expectedInput }: RawBranch): string[] {
  const fields = (shape: TypeShape | undefined, at: string): string[] =>
    shape?.type === "record"
      ? Object.entries(shape.properties).flatMap(([name, inner]) =>
          fields(inner, `${at}${name}.`),
        )
      : [`${at.slice(0, -1)}${shape?.type === "union" ? "?" : ""}`];
  return expectedInput === undefined || expectedInput === null
    ? []
    : fields(expectedInput, "");
}

/** Each function's branches, with the body fields each one reads. */
function pathsBy(units: readonly RawCodeStructure[]): Record<string, string[]> {
  return Object.fromEntries(
    units.map(({ identity, branches }) => [
      identity.name,
      branches.map((branch) => {
        const fields = readOn(branch).map((field) => field.split(".").at(-1));
        return fields.length === 0
          ? shown(branch)
          : `${shown(branch)} reads ${fields.join(", ")}`;
      }),
    ]),
  );
}

describe("a Rust function that sends a request", () => {
  it("is a client of each route it calls, once, under the type its impl block is for", async () => {
    const units = await unitsOf(
      "struct Api { http: relay::Client }",
      "impl Api {",
      "    async fn load(&self, id: u32) {",
      '        self.http.get(&format!("https://shop.example.com/orders/{id}")).await;',
      '        self.http.get(&format!("https://shop.example.com/orders/{id}")).await;',
      '        self.http.put("https://shop.example.com/orders").json(&id).send().await;',
      "    }",
      "}",
      'async fn load() { relay::get("https://shop.example.com/up").await; }',
      "fn quiet() {}",
    );

    expect(units.map(request)).toEqual([
      "Api.load GET /orders/{id}",
      "Api.load PUT /orders",
      "load GET /up",
    ]);
    expect(units[0]).toMatchObject({
      identity: { name: "load", kind: "client", file: "src/main.rs" },
      statusAccessors: ["status"],
      bodyAccessors: ["json", "text"],
      failureDelivery: "response",
    });
  });

  it("is the closure or the async block the call is in, numbered the way Rust's symbols are", async () => {
    const units = await unitsOf(
      "async fn sync() {",
      "    tokio::spawn(async move {",
      '        relay::get("https://shop.example.com/first").await;',
      "    });",
      "    let later = || async {",
      '        relay::get("https://shop.example.com/second").await;',
      "    };",
      "}",
      "static WARM: Lazy<u8> = Lazy::new(|| {",
      '    relay::get("https://shop.example.com/warm");',
      "    1",
      "});",
    );

    expect(units.map(request)).toEqual([
      "sync::{closure#0} GET /first",
      "sync::{closure#1}::{closure#0} GET /second",
      "{closure#0} GET /warm",
    ]);
  });

  it("isn't one in code that only a test build has, or when it only builds the request", async () => {
    const units = await unitsOf(
      'fn built(http: &relay::Client) { http.put("https://shop.example.com/a"); }',
      "#[cfg(test)]",
      "mod tests {",
      '    async fn ping() { relay::get("https://shop.example.com/b").await; }',
      "}",
    );

    expect(units.map(request)).toEqual([]);
  });
});

describe("the paths of a client", () => {
  it("say which statuses it tests for, however the test is written", async () => {
    const units = await unitsOf(
      "use reqwest::StatusCode;",
      "async fn ifs() -> Result<Option<u8>, relay::Error> {",
      '    let resp = relay::get("https://shop.example.com/ifs").await?;',
      "    if resp.status() == StatusCode::NOT_FOUND { return Ok(None); }",
      "    if !resp.status().is_success() { panic!(); }",
      "    Ok(Some(1))",
      "}",
      "async fn arms() -> u8 {",
      '    let resp = relay::get("https://shop.example.com/arms").await.unwrap();',
      "    match resp.status() {",
      "        StatusCode::OK | StatusCode::CREATED => 1,",
      "        s if s.is_server_error() => 2,",
      "        _ => 3,",
      "    }",
      "}",
      "async fn ranges() -> u8 {",
      '    let resp = relay::get("https://shop.example.com/ranges").await.unwrap();',
      "    match resp.status().as_u16() {",
      "        200..=299 => 1,",
      "        400.. => 2,",
      "        _ => 3,",
      "    }",
      "}",
      "async fn kept() -> u8 {",
      '    let resp = relay::get("https://shop.example.com/kept").await.unwrap();',
      "    let status = resp.status();",
      "    let ok = status.is_success() && status != StatusCode::NO_CONTENT;",
      "    if ok { 1 } else { 2 }",
      "}",
    );

    expect(pathsBy(units)).toEqual({
      ifs: [
        "throw Err | (sent failed)",
        "return | not (sent failed) | resp().status === 404",
        "throw panic | not (sent failed) | not resp().status === 404 | !(resp().status >= 200 && resp().status <= 299)",
        "return | not (sent failed) | not resp().status === 404 | not (!(resp().status >= 200 && resp().status <= 299))",
      ],
      arms: [
        "return | resp().status === 200 || resp().status === 201",
        "return | !(resp().status === 200 || resp().status === 201) && resp().status >= 500",
        "return | not (resp().status === 200 || resp().status === 201) | not (!(resp().status === 200 || resp().status === 201) && resp().status >= 500)",
      ],
      ranges: [
        "return | resp().status >= 200 && resp().status <= 299",
        "return | !(resp().status >= 200 && resp().status <= 299) && resp().status >= 400",
        "return | not (resp().status >= 200 && resp().status <= 299) | not (!(resp().status >= 200 && resp().status <= 299) && resp().status >= 400)",
      ],
      kept: [
        "return | resp().status >= 200 && resp().status <= 299 && resp().status !== 204",
        "return | not (resp().status >= 200 && resp().status <= 299 && resp().status !== 204)",
      ],
    });
  });

  it("read the status through a `?`, and leave out an arm after one for every value", async () => {
    const units = await unitsOf(
      "async fn tried() -> Result<u8, relay::Error> {",
      '    let sent = relay::get("https://shop.example.com/tried").await;',
      "    if sent?.status().is_success() { return Ok(1); }",
      "    Ok(2)",
      "}",
      "async fn late() -> u8 {",
      '    let resp = relay::get("https://shop.example.com/late").await.unwrap();',
      "    match resp.status().as_u16() {",
      "        _ => 1,",
      "        404 => 2,",
      "    }",
      "}",
    );

    expect(pathsBy(units)).toEqual({
      tried: [
        "throw Err | (sent failed)",
        "return | not (sent failed) | sent().status >= 200 && sent().status <= 299",
        "return | not (sent failed) | not (sent().status >= 200 && sent().status <= 299)",
      ],
      late: ["return"],
    });
  });

  it("say when an Option has a value, whichever way the code asks", async () => {
    const units = await unitsOf(
      "async fn asks(old: Option<u8>, stale: Option<u8>) -> u8 {",
      '    let resp = relay::get("https://shop.example.com/asks").await.unwrap();',
      "    if stale.is_some() { return 1; }",
      "    if let Some(value) = old && resp.status().is_success() { return 2; }",
      "    match old { None => 3, Some(_) => 4 }",
      "}",
      "async fn needs(old: Option<u8>) -> u8 {",
      "    let Some(value) = old else { return 1; };",
      '    relay::get("https://shop.example.com/needs").await.unwrap().status().as_u16() as u8',
      "}",
    );

    const isRead =
      "old != null && resp().status >= 200 && resp().status <= 299";
    expect(pathsBy(units)).toEqual({
      asks: [
        "return | stale != null",
        `return | not stale != null | ${isRead}`,
        `return | not stale != null | not (${isRead}) | old == null`,
        `return | not stale != null | not (${isRead}) | not old == null`,
      ],
      needs: ["return | old == null", "return | not old == null"],
    });
  });

  it("read a field of what a call gives, and keep the text of a test they can't follow", async () => {
    const units = await unitsOf(
      "async fn asks(names: Vec<u8>) -> u8 {",
      '    let resp = relay::get("https://shop.example.com/asks").await.unwrap();',
      "    if limits().unwrap().most > 3 { return 1; }",
      "    if names.contains(&1) { return 2; }",
      "    if let [1, ..] = names[..] { return 3; }",
      "    4",
      "}",
    );

    expect(pathsBy(units)).toEqual({
      asks: [
        "return | limits().most > 3",
        "return | not limits().most > 3 | (names.contains(&1))",
        "return | not limits().most > 3 | not (names.contains(&1)) | (names[..] matches [1, ..])",
        "return | not limits().most > 3 | not (names.contains(&1)) | not (names[..] matches [1, ..])",
      ],
    });
  });

  it("read a `?` on the client's own check as a test of the status", async () => {
    const units = await unitsOf(
      "async fn tried() -> Result<Order, relay::Error> {",
      '    let resp = relay::get("https://shop.example.com/tried").await?;',
      "    let order = resp.checked()?.json().await?;",
      "    Ok(order)",
      "}",
      "async fn mapped() -> Result<Order, Fault> {",
      '    let resp = relay::get("https://shop.example.com/mapped").await.map_err(|_| Fault::Missing)?;',
      "    let resp = resp.checked().map_err(|_| Fault::Refused)?;",
      "    resp.json::<Order>().await.map_err(|_| Fault::Missing)",
      "}",
      "async fn arms() -> Option<Order> {",
      '    let resp = relay::get("https://shop.example.com/arms").await.ok()?;',
      "    match resp.checked() {",
      "        Ok(good) => good.json().await.ok(),",
      "        Err(_) => None,",
      "    }",
      "}",
    );

    expect(pathsBy(units)).toEqual({
      tried: [
        "throw Err | (sent failed)",
        "throw Err | not (sent failed) | !(resp().status <= 399)",
        "throw Err | not (sent failed) | not !(resp().status <= 399) | (resp.checked()?.json().await failed)",
        "return | not (sent failed) | not !(resp().status <= 399) | not (resp.checked()?.json().await failed) reads id, total, note?",
      ],
      mapped: [
        "throw Err | (sent.map_err(|_| Fault::Missing) failed)",
        "throw Err | not (sent.map_err(|_| Fault::Missing) failed) | !(resp().status <= 399)",
        "return | not (sent.map_err(|_| Fault::Missing) failed) | not !(resp().status <= 399) reads id, total, note?",
      ],
      arms: [
        "throw Err | (sent.ok() failed)",
        "return | not (sent.ok() failed) | resp().status <= 399 reads id, total, note?",
        "throw Err | not (sent.ok() failed) | not resp().status <= 399",
      ],
    });
  });
});

describe("the body fields a client reads", () => {
  it("are the ones serde takes for the type the body goes into", async () => {
    const units = await unitsOf(
      "async fn typed() {",
      '    let resp = relay::get("https://shop.example.com/typed").await.unwrap();',
      "    let order: Order = resp.json().await.unwrap();",
      "}",
      "async fn held() {",
      '    let order: Result<Order, relay::Error> = relay::get("https://shop.example.com/held").await.unwrap().json().await;',
      "}",
      "async fn given() -> Result<Order, relay::Error> {",
      '    Ok(relay::get("https://shop.example.com/given").await?.json().await?)',
      "}",
      "async fn whole() -> Order {",
      '    relay::get("https://shop.example.com/whole").await.unwrap().json().await.unwrap()',
      "}",
      "async fn perhaps() {",
      '    let order = relay::get("https://shop.example.com/perhaps").await.unwrap().json::<Option<Order>>().await;',
      "}",
      "async fn unseen() {",
      '    let value = relay::get("https://shop.example.com/unseen").await.unwrap().json::<_>().await;',
      "    use_it(value);",
      "}",
      "async fn text() -> String {",
      '    relay::get("https://shop.example.com/text").await.unwrap().text().await.unwrap()',
      "}",
      "async fn other(file: File) -> Order {",
      '    relay::get("https://shop.example.com/other").await;',
      "    file.json().unwrap()",
      "}",
    );
    const fields = ["json.id", "json.total", "json.note?"];

    expect(
      Object.fromEntries(
        units.map((unit) => [
          unit.identity.name,
          unit.branches.map(readOn).at(-1),
        ]),
      ),
    ).toEqual({
      typed: fields,
      held: fields,
      given: fields,
      whole: fields,
      perhaps: fields,
      unseen: [],
      text: [],
      other: [],
    });
  });

  it("are those of the return type only when the function returns what it read", async () => {
    const units = await unitsOf(
      "async fn named() -> Result<Order, relay::Error> {",
      '    let order = relay::get("https://shop.example.com/named").await?.json().await?;',
      "    Ok(order)",
      "}",
      "async fn another(old: Order) -> Result<Order, relay::Error> {",
      '    let seen = relay::get("https://shop.example.com/another").await?.json().await?;',
      "    log(seen);",
      "    Ok(old)",
      "}",
      "async fn built() -> Result<Order, relay::Error> {",
      '    let id = relay::get("https://shop.example.com/built").await?.json().await?;',
      "    Ok(Order { id, total: 1.0, note: None })",
      "}",
    );

    expect(
      Object.fromEntries(
        units.map((unit) => [
          unit.identity.name,
          unit.branches.map(readOn).at(-1),
        ]),
      ),
    ).toEqual({
      named: ["json.id", "json.total", "json.note?"],
      another: [],
      built: [],
    });
  });

  it("aren't on a path that a status test turns away before the read", async () => {
    const [unit] = await unitsOf(
      "async fn fetch() -> Option<Order> {",
      '    let resp = relay::get("https://shop.example.com/orders/1").await.ok()?;',
      "    if resp.status() == 404 { return None; }",
      "    Some(resp.json::<Order>().await.unwrap())",
      "}",
    );

    expect(unit?.branches.map((branch) => readOn(branch).length)).toEqual([
      0, 0, 3,
    ]);
  });
});

describe("a function that gives its response back", () => {
  it("leaves the status to its caller, with the response bare or in an Ok", async () => {
    const units = await unitsOf(
      "async fn whole() -> Result<relay::Response, relay::Error> {",
      '    relay::get("https://shop.example.com/whole").await',
      "}",
      "async fn named() -> Result<relay::Response, relay::Error> {",
      '    let resp = relay::get("https://shop.example.com/named").await?;',
      "    Ok(resp)",
      "}",
      "async fn checked() -> Result<relay::Response, relay::Error> {",
      '    relay::get("https://shop.example.com/checked").await?.checked()',
      "}",
      "async fn status() -> Result<u16, relay::Error> {",
      '    let resp = relay::get("https://shop.example.com/status").await?;',
      "    Ok(resp.status().as_u16())",
      "}",
    );

    expect(
      units.map((unit) => [
        unit.identity.name,
        unit.handsResponseToCaller === true,
      ]),
    ).toEqual([
      ["whole", true],
      ["named", true],
      ["checked", true],
      ["status", false],
    ]);
  });
});
