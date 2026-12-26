import { describe, expect, it } from "vitest";

import { sentValue as sent } from "./__fixtures__/evaluatedProject.js";

describe("an if or a match written inside an expression", () => {
  it("joins an if's two arms, and keeps only the arm that doesn't leave", async () => {
    expect(
      await sent(
        'fn main(fresh: bool) { send(if fresh { "/a" } else { "/b" }); }',
      ),
    ).toBe("(/a|/b)");
    expect(
      await sent(
        'fn main(fresh: bool) { send(if fresh { return } else { "/b" }); }',
      ),
    ).toBe("/b");
    expect(
      await sent(
        'fn main(fresh: bool) { send(if fresh { "/a" } else { panic!("no") }); }',
      ),
    ).toBe("/a");
  });

  it("reads a match arm by arm, skipping the arms that leave", async () => {
    expect(
      await sent(
        'fn main() { let n = 1; send(match n { 0 => "/zero", 1 => "/one", _ => "/many" }); }',
      ),
    ).toBe("/one");
    expect(
      await sent(
        'fn main(n: u8) { send(match n { 0 => return, _ => "/some" }); }',
      ),
    ).toBe("/some");
    expect(
      await sent(
        'fn main() { let found = Some("/f"); send(match found { Some(p) => p, None => return }); }',
      ),
    ).toBe("/f");
  });
});

describe("operators", () => {
  it("adds, subtracts and negates numbers", async () => {
    expect(await sent("fn main() { send(200 + 4); }")).toBe("204");
    expect(await sent("fn main() { send(-(3 - 1)); }")).toBe("-2");
    expect(await sent("fn main(n: u16) { send(n + 1); }")).toBe("?value");
    expect(await sent("fn main(n: u16) { send(n - 1); }")).toBe("?value");
  });

  it("compares numbers, and settles && and || on what each side is", async () => {
    expect(
      await sent(
        'fn main() { send(if 3 < 4 && 4 <= 4 && 5 > 4 && 5 >= 6 { "/yes" } else { "/no" }); }',
      ),
    ).toBe("/no");
    expect(
      await sent(
        'fn main() { send(if 1 != 2 || false { "/differ" } else { "/same" }); }',
      ),
    ).toBe("/differ");
    expect(
      await sent(
        'fn main() { send(if !(1 != 1) { "/same" } else { "/differ" }); }',
      ),
    ).toBe("/same");
    expect(
      await sent(
        'fn main(n: u16) { send(if n > 3 || n == 0 { "/edge" } else { "/middle" }); }',
      ),
    ).toBe("(/edge|/middle)");
  });

  it("reads through a reference, a dereference, a cast and parentheses", async () => {
    expect(
      await sent("fn main() { let n: u16 = 404; send((*&n) as u32); }"),
    ).toBe("404");
  });
});

describe("values built from parts", () => {
  it("reads a tuple's field, an array's element and vec! joined", async () => {
    expect(
      await sent('fn main() { let pair = (201, "/made"); send(pair.1); }'),
    ).toBe("/made");
    expect(
      await sent('fn main() { let parts = ["/a", "/b"]; send(parts[1]); }'),
    ).toBe("/b");
    expect(await sent('fn main() { send(vec!["a", "b"].join("/")); }')).toBe(
      "a/b",
    );
    expect(await sent("fn main() { send([0u8; 4]); }")).toBe("?value");
  });

  it("reads a struct literal with a field written by its name alone and the rest from another value", async () => {
    const ROUTE = [
      "struct Route { path: &'static str, status: u16 }",
      "fn main() {",
      '    let path = "/r";',
      '    let base = Route { path: "/b", status: 200 };',
      "    let route = Route { path, ..base };",
    ];
    expect(await sent(...ROUTE, "    send(route.path);", "}")).toBe("/r");
    expect(await sent(...ROUTE, "    send(route.status);", "}")).toBe("200");
  });

  it("gives a number's text for to_string", async () => {
    expect(await sent("fn main() { send(404.to_string()); }")).toBe("404");
  });

  it("writes a boolean and a number into format!, and leaves out the point of a whole float", async () => {
    expect(
      await sent('fn main() { send(format!("/{}/{}/{}", true, 404, 1.0)); }'),
    ).toBe("/true/404/1");
  });

  it.each([
    ['"/{:02}/{page:03}", 5', "/05/005"],
    ['"/{:?}/{:?}", "a", page', '/"a"/5'],
    ['"/{:?}/{}/{:?}", 1.0, 1.0, 0.00001', "/1.0/1/{value}"],
    ['"/{:.1}/{}", 1.25, page', "/{value}/5"],
    ['"/{page:>5}"', "/{page}"],
  ])(
    "writes format!(%s) as Rust does, or leaves a hole",
    async (format, written) => {
      expect(
        await sent(`fn main() { let page = 5; send(format!(${format})); }`),
      ).toBe(written);
    },
  );

  it("joins a path, with a part starting with / in place of the path", async () => {
    expect(
      await sent(
        "use std::path::Path;",
        'fn main() { send(Path::new("/srv").join("/etc")); }',
      ),
    ).toBe("/etc");
    expect(
      await sent(
        "use std::path::Path;",
        'fn main() { send(Path::new("/srv").join()); }',
      ),
    ).toBe("?value");
  });

  it("reads what an awaited call gives", async () => {
    expect(
      await sent(
        'async fn route() -> &\'static str { "/r" }',
        "fn main() { let _ = async { send(route().await); }; }",
      ),
    ).toBe("/r");
  });

  it("reads the default unwrap_or_else gives from a closure, and leaves a function passed by name unknown", async () => {
    expect(
      await sent(
        'fn fallback() -> &\'static str { "/f" }',
        "fn main(found: Option<&'static str>) { send(found.unwrap_or_else(fallback)); }",
      ),
    ).toBe("?fallback");
    expect(
      await sent(
        "fn main(found: Result<&'static str, u8>) {",
        '    send(found.unwrap_or_else(|_| "/e"));',
        "}",
      ),
    ).toBe("/e");
  });

  it("reads a constant whose value is true, or a negative number", async () => {
    expect(
      await sent("const OPEN: bool = true;", "fn main() { send(OPEN); }"),
    ).toBe("true");
    expect(
      await sent("const LIMIT: i32 = -4;", "fn main() { send(LIMIT); }"),
    ).toBe("-4");
  });
});

describe("blocks and closures", () => {
  it("reads a block, an unsafe block and a closure called in place", async () => {
    expect(await sent('fn main() { send({ "/block" }); }')).toBe("/block");
    expect(await sent('fn main() { send(unsafe { "/unsafe" }); }')).toBe(
      "/unsafe",
    );
    expect(await sent('fn main() { send((|| "/c")()); }')).toBe("/c");
    expect(
      await sent('fn main() { send((|x: &str| { let y = x; y })("/d")); }'),
    ).toBe("/d");
    expect(
      await sent(
        'fn main() { send((|fresh: bool| if fresh { "/a" } else { "/b" })(true)); }',
      ),
    ).toBe("/a");
  });

  it("reads a value inside a closure and an async block from what each writes", async () => {
    expect(
      await sent(
        "fn main() {",
        '    let run = |prefix: &str| { let route = "/in"; send(route); };',
        "}",
      ),
    ).toBe("/in");
    expect(
      await sent(
        "fn main() {",
        '    let task = async move { let route = "/later"; send(route); };',
        "}",
      ),
    ).toBe("/later");
  });

  it("reads a function a name is given", async () => {
    expect(
      await sent(
        'fn route() -> &\'static str { "/fn" }',
        "fn main() { let pick = route; send(pick()); }",
      ),
    ).toBe("/fn");
  });

  it("leaves unknown a name a closure assigns, and a list a callback given to an unknown call can change", async () => {
    expect(
      await sent(
        "fn main() {",
        '    let mut route = "/a";',
        '    let mut set = || route = "/b";',
        "    set();",
        "    send(route);",
        "}",
      ),
    ).toBe("?route");
    expect(
      await sent(
        "fn main(items: Vec<&'static str>) {",
        '    let mut parts = vec!["/a"];',
        "    items.iter().for_each(|x| parts.push(x));",
        '    send(parts.join(""));',
        "}",
      ),
    ).toBe("?value");
  });

  it("leaves a tuple struct given to a name and never called as a function nobody reads", async () => {
    expect(
      await sent(
        "struct Wrapped(&'static str);",
        "fn main() { let make = Wrapped; send(make); }",
      ),
    ).toBe("?make");
  });
});

describe("patterns", () => {
  it("tests a tuple by its parts", async () => {
    expect(
      await sent(
        "fn main() {",
        '    let pair = (1, "/one");',
        "    let route = match pair { (0, p) => p, (1, ..) => pair.1, (_, b) => b };",
        "    send(route);",
        "}",
      ),
    ).toBe("/one");
  });

  it("tests a struct pattern's named field, and binds one written by its name alone", async () => {
    const FAULT = [
      "enum Fault { Invalid { field: &'static str }, Other }",
      "fn main() {",
    ];
    expect(
      await sent(
        ...FAULT,
        '    let fault = Fault::Invalid { field: "/inv" };',
        '    let route = match fault { Fault::Invalid { field: "/x" } => "/x", Fault::Invalid { field } => field, Fault::Other => "/o" };',
        "    send(route);",
        "}",
      ),
    ).toBe("/inv");
  });

  it("binds a name with @, ref and mut", async () => {
    expect(
      await sent(
        "fn main() {",
        '    let found = Some("/s");',
        '    let route = match found { whole @ Some(_) => whole.unwrap(), None => "/n" };',
        "    send(route);",
        "}",
      ),
    ).toBe("/s");
    expect(
      await sent(
        "fn main() {",
        '    let found = Some("/s");',
        '    let route = match found { Some(ref p) => *p, None => "/n" };',
        "    send(route);",
        "}",
      ),
    ).toBe("/s");
    expect(
      await sent(
        "fn main() {",
        '    let found = Some("/s");',
        '    let route = match found { Some(mut p) => p, None => "/n" };',
        "    send(route);",
        "}",
      ),
    ).toBe("/s");
  });

  it("tests either side of an or-pattern, and leaves unknown a name it binds", async () => {
    expect(
      await sent(
        "fn main() {",
        "    let n = 2;",
        '    let route = match n { 1 | 2 => "/low", _ => "/high" };',
        "    send(route);",
        "}",
      ),
    ).toBe("/low");
    expect(
      await sent(
        "enum Shelf { Top(&'static str), Side(&'static str) }",
        "fn main() {",
        '    let shelf = Shelf::Top("/top");',
        "    let route = match shelf { Shelf::Top(p) | Shelf::Side(p) => p };",
        "    send(route);",
        "}",
      ),
    ).toBe("?route");
  });

  it("compares with a constant, a negative number and a reference", async () => {
    expect(
      await sent(
        "const MAX: u16 = 3;",
        "fn main() {",
        "    let n = 3;",
        '    let route = match n { MAX => "/max", _ => "/other" };',
        "    send(route);",
        "}",
      ),
    ).toBe("/max");
    expect(
      await sent(
        "fn main() {",
        "    let n = -1;",
        '    let route = match n { -1 => "/negative", _ => "/other" };',
        "    send(route);",
        "}",
      ),
    ).toBe("/negative");
    expect(
      await sent(
        "fn main() {",
        "    let n = 1;",
        '    let route = match &n { &1 => "/one", _ => "/other" };',
        "    send(route);",
        "}",
      ),
    ).toBe("/one");
  });

  it("compares a lowercase constant a path gives, rather than binding it", async () => {
    expect(
      await sent(
        "mod limits { pub const low: u8 = 1; }",
        "fn main(n: u8) {",
        '    let route = match n { limits::low => "/low", _ => "/other" };',
        "    send(route);",
        "}",
      ),
    ).toBe("(/low|/other)");
  });

  it("tests a guard after the pattern", async () => {
    const GUARDED = [
      "fn pick(n: u16) -> &'static str {",
      '    match n { x if x > 3 => "/big", _ if n == 0 => "/zero", _ => "/small" }',
      "}",
    ];
    expect(await sent(...GUARDED, "fn main() { send(pick(5)); }")).toBe("/big");
    expect(await sent(...GUARDED, "fn main() { send(pick(0)); }")).toBe(
      "/zero",
    );
  });
});

describe("statements", () => {
  it("assigns a name, adds to it, and assigns it an if", async () => {
    expect(
      await sent(
        'fn main() { let mut route = "/a"; route = "/b"; send(route); }',
      ),
    ).toBe("/b");
    expect(await sent("fn main() { let mut n = 200; n += 4; send(n); }")).toBe(
      "204",
    );
    expect(
      await sent(
        "fn main(fresh: bool) {",
        '    let mut route = "/a";',
        '    route = if fresh { "/b" } else { "/c" };',
        "    send(route);",
        "}",
      ),
    ).toBe("(/b|/c)");
    expect(
      await sent('fn main() { let route; route = "/late"; send(route); }'),
    ).toBe("/late");
  });

  it("binds a let else, and a let that takes a value apart", async () => {
    expect(
      await sent(
        "fn main() {",
        '    let found = Some("/s");',
        "    let Some(route) = found else { return };",
        "    send(route);",
        "}",
      ),
    ).toBe("/s");
    expect(
      await sent(
        'fn main() { let (status, route) = (200, "/pair"); send(route); }',
      ),
    ).toBe("/pair");
  });

  it("gives a let the value an unsafe block, a match with an arm that panics and a returned match give", async () => {
    expect(
      await sent('fn main() { let route = unsafe { "/u" }; send(route); }'),
    ).toBe("/u");
    expect(
      await sent(
        "fn main(n: u8) {",
        '    let route = match n { 0 => "/zero", _ => unreachable!() };',
        "    send(route);",
        "}",
      ),
    ).toBe("/zero");
    expect(
      await sent(
        "fn pick(n: u8) -> &'static str {",
        '    if n == 0 { return match n { 0 => "/zero", _ => "/other" }; }',
        '    "/n"',
        "}",
        "fn main() { send(pick(0)); }",
      ),
    ).toBe("/zero");
  });

  it("steps over a loop that doesn't touch a name, with break and continue inside", async () => {
    expect(
      await sent(
        "fn main(parts: Vec<u8>, done: bool) {",
        '    let route = "/kept";',
        "    for part in parts { if part == 0 { continue; } }",
        "    while done { break; }",
        "    loop { break; }",
        "    send(route);",
        "}",
      ),
    ).toBe("/kept");
  });
});

describe("parameters", () => {
  it("binds a mut parameter and one a tuple struct pattern takes apart", async () => {
    expect(
      await sent(
        "struct Wrapped(&'static str);",
        "fn shown(mut route: &'static str) -> &'static str { route }",
        "fn taken(Wrapped(route): Wrapped) -> &'static str { route }",
        'fn main() { send(format!("{}{}", shown("/a"), taken(Wrapped("/b")))); }',
      ),
    ).toBe("/a/b");
  });
});

describe("what an expression inside an argument leaves unknown", () => {
  it("leaves unknown an if with no else, an if let, a match arm that runs statements and a match every arm of which leaves", async () => {
    expect(
      await sent('fn main(fresh: bool) { send(if fresh { "/a" }); }'),
    ).toBe("?value");
    expect(
      await sent(
        "fn main(found: Option<&'static str>) {",
        '    send(if let Some(p) = found { p } else { "/x" });',
        "}",
      ),
    ).toBe("?value");
    expect(
      await sent(
        'fn main(n: u8) { send(match n { 0 => "/zero", _ => { let b = "/b"; b } }); }',
      ),
    ).toBe("?value");
    expect(
      await sent("fn main(n: u8) { send(match n { _ => return }); }"),
    ).toBe("?value");
  });

  it("leaves unknown a macro it doesn't read", async () => {
    expect(await sent('fn main() { send(env!("HOME")); }')).toBe("?value");
  });

  it("leaves unknown a match with no arms, on a type with no values", async () => {
    expect(
      await sent("enum Never {}", "fn main(n: Never) { send(match n {}); }"),
    ).toBe("?value");
    expect(
      await sent(
        "enum Never {}",
        "fn main(n: Never) { let route = match n {}; send(route); }",
      ),
    ).toBe("?route");
  });
});

describe("calls", () => {
  it("runs a project's method named like a library function, rather than the library's row", async () => {
    expect(
      await sent(
        "struct Config { path: &'static str }",
        "impl Config { fn parse(&self) -> &'static str { self.path } }",
        'fn main() { let config = Config { path: "/conf" }; send(config.parse()); }',
      ),
    ).toBe("/conf");
    expect(
      await sent("fn main(text: String) { send(text.parse::<u16>()); }"),
    ).toBe("?value");
  });

  it("calls a tuple struct through a name it is given", async () => {
    expect(
      await sent(
        "struct Wrapped(&'static str);",
        'fn main() { let make = Wrapped; send(make("/w").0); }',
      ),
    ).toBe("/w");
  });

  it("joins a URL with a part nobody knows as unknown", async () => {
    expect(
      await sent(
        "fn main(segment: &str) {",
        '    send(url::Url::parse("https://depot.test/").unwrap().join(segment).unwrap());',
        "}",
      ),
    ).toBe("?value");
  });

  it("keeps the value inside through a call that changes only the error side", async () => {
    const LOAD = [
      "enum Fault { Stale }",
      "fn load(fresh: bool) -> Result<&'static str, Fault> {",
      "    if fresh { return Err(Fault::Stale); }",
      '    Ok("/light")',
      "}",
    ];
    expect(
      await sent(
        ...LOAD,
        'fn main() { send(load(false).map_err(|_| "failed").unwrap()); }',
      ),
    ).toBe("/light");
    expect(
      await sent(...LOAD, "fn main() { send(load(false).ok().unwrap()); }"),
    ).toBe("/light");
  });
});

describe("where a read is", () => {
  it("reads a name inside an if let's body, a loop's body and a break", async () => {
    expect(
      await sent(
        'fn main() { let found = Some("/s"); if let Some(p) = found { send(p); } }',
      ),
    ).toBe("/s");
    expect(
      await sent(
        "fn main(parts: Vec<u8>) {",
        '    let route = "/x";',
        "    for _ in parts { send(route); }",
        "}",
      ),
    ).toBe("/x");
    expect(
      await sent('fn main() { let route = "/x"; loop { break send(route); } }'),
    ).toBe("/x");
  });

  it("shows a list as its items", async () => {
    expect(await sent('fn main() { send(vec!["/a", "/b"]); }')).toBe(
      "[/a, /b]",
    );
  });
});
