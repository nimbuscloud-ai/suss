import { describe, expect, it } from "vitest";

import { STRINGS_ONLY } from "./constantText.js";
import { join } from "./lattice.js";
import { joined } from "./operations.js";
import {
  environmentPartsOf,
  hostOf,
  isLocalUrl,
  pathIsOnlyHoles,
  pathOf,
  requestUrlOf,
  routePatternOf,
  statedRequestPath,
  unreadInRoutePattern,
} from "./routePath.js";
import {
  askedOfEnvironment,
  concat,
  constant,
  environmentHole,
  hole,
  holePiece,
  markedMayStartQuery,
  overUnread,
  sequence,
  string,
  text,
  textPiece,
  unaskedHole,
  type Value,
  withSlashesEscaped,
} from "./value.js";

const written = (parts: readonly Value[]): Value => concat(parts, STRINGS_ONLY);

describe("routePatternOf", () => {
  it("keeps the ? that marks an optional parameter", () => {
    expect(routePatternOf(text("/:pk/:filename?"))).toBe("/:pk/:filename?");
    expect(
      routePatternOf(string([holePiece("base"), textPiece(["/:id?/raw"])])),
    ).toBe("{base}/:id?/raw");
  });

  it("reads everything else the way pathOf does", () => {
    expect(routePatternOf(text("https://api.example.com/users"))).toBe(
      "/users",
    );
    expect(routePatternOf(text(""))).toBeUndefined();
    expect(routePatternOf(constant(404))).toBeUndefined();
  });
});

describe("unreadInRoutePattern", () => {
  it.each([
    ["none in a path that reads as text", text("/users/:id"), []],
    [
      "a value after the first slash",
      string([textPiece(["/admin/"]), holePiece("PREFIX")]),
      ["PREFIX"],
    ],
    [
      "one value written twice",
      string([textPiece(["/"]), holePiece("X"), holePiece("X")]),
      ["X"],
    ],
    [
      "none for a choice between two texts",
      string([textPiece(["/"]), textPiece(["v1", "v2"])]),
      [],
    ],
    [
      "a choice suss can't write out",
      string([textPiece(["/"]), textPiece(["a?", "b"])]),
      ["value"],
    ],
    [
      "none in the host",
      string([textPiece(["https://"]), holePiece("HOST"), textPiece(["/a"])]),
      [],
    ],
    ["none in a value that isn't a string", constant(404), []],
  ])("gives %s", (_what, value, parts) => {
    expect(unreadInRoutePattern(value)).toEqual(parts);
  });
});

describe("pathOf on one literal", () => {
  it("keeps a plain path as written", () => {
    expect(pathOf(text("/users/list"))).toBe("/users/list");
  });

  it("drops the origin of an absolute URL", () => {
    expect(pathOf(text("https://api.example.com/users?page=2#top"))).toBe(
      "/users",
    );
  });

  it("drops the origin of a protocol-relative URL", () => {
    expect(pathOf(text("//api.example.com/users"))).toBe("/users");
  });

  it("strips an origin the URL parser rejects", () => {
    expect(pathOf(text("https://"))).toBeUndefined();
    expect(pathOf(text("//"))).toBeUndefined();
  });

  it("ends the path where the query starts", () => {
    expect(pathOf(text("/users?page=2"))).toBe("/users");
    expect(pathOf(text("/users#top"))).toBe("/users");
  });

  it("gives undefined for an empty path", () => {
    expect(pathOf(text(""))).toBeUndefined();
    expect(pathOf(text("?page=2"))).toBeUndefined();
  });

  it("gives undefined for a value that is not a string", () => {
    expect(pathOf(constant(404))).toBeUndefined();
    expect(pathOf(hole("route"))).toBeUndefined();
  });

  it("gives undefined for a URL fetch reads without a request", () => {
    expect(pathOf(text("data:image/svg+xml;base64,PHN2Zz4="))).toBeUndefined();
    expect(pathOf(text("blob:https://app.example.com/1f2e"))).toBeUndefined();
    expect(pathOf(text("about:blank"))).toBeUndefined();
  });
});

describe("isLocalUrl", () => {
  it("is true for a local scheme, whatever its case", () => {
    expect(isLocalUrl(text("data:text/plain,hi"))).toBe(true);
    expect(isLocalUrl(text("DATA:text/plain,hi"))).toBe(true);
  });

  it("is true when the text before a hole starts with a local scheme", () => {
    expect(
      isLocalUrl(
        string([textPiece(["data:image/png;base64,"]), holePiece("b64")]),
      ),
    ).toBe(true);
  });

  it("is false for a network URL, a path, a hole and a non-string", () => {
    expect(isLocalUrl(text("https://api.example.com/data:x"))).toBe(false);
    expect(isLocalUrl(text("/data:export"))).toBe(false);
    expect(isLocalUrl(string([holePiece("base"), textPiece(["data:"])]))).toBe(
      false,
    );
    expect(isLocalUrl(constant(1))).toBe(false);
  });
});

describe("pathOf on a string with holes", () => {
  it("spells a hole by its name", () => {
    expect(pathOf(string([textPiece(["/pet/"]), holePiece("id")]))).toBe(
      "/pet/{id}",
    );
  });

  it("spells a hole with the segments it takes", () => {
    expect(
      pathOf(string([textPiece(["/files/"]), holePiece("rest", "any")])),
    ).toBe("/files/{rest*}");
  });

  it("spells a piece that is one of a few texts as a set", () => {
    expect(
      pathOf(string([textPiece(["/api/"]), textPiece(["v1", "v2"])])),
    ).toBe("/api/(v1|v2)");
  });

  it("spells a set an option of which cannot be read back as a hole", () => {
    expect(
      pathOf(string([textPiece(["/api/"]), textPiece(["v1", "v2?x"])])),
    ).toBe("/api/{value}");
  });

  it("leaves a hole inside the authority out of the path", () => {
    expect(
      pathOf(
        string([
          textPiece(["https://"]),
          holePiece("host"),
          textPiece(["/users/"]),
          holePiece("id"),
        ]),
      ),
    ).toBe("/users/{id}");
  });

  it("treats a hole standing for the whole origin as the authority", () => {
    expect(
      pathOf(string([holePiece("base"), textPiece(["://host/users"])])),
    ).toBe("/users");
  });

  it("gives undefined when the authority never ends", () => {
    expect(
      pathOf(string([textPiece(["https://"]), holePiece("host")])),
    ).toBeUndefined();
  });

  it("leaves a hole after the query out of the path", () => {
    expect(
      pathOf(string([textPiece(["/users?page="]), holePiece("page")])),
    ).toBe("/users");
  });

  it("finds no path when a hole hides the authority behind a scheme", () => {
    expect(
      pathOf(string([holePiece("scheme"), textPiece([":"]), holePiece("url")])),
    ).toBeUndefined();
    expect(
      pathOf(
        string([
          holePiece("host"),
          textPiece([":"]),
          holePiece("port"),
          textPiece(["/health"]),
        ]),
      ),
    ).toBe("/health");
  });

  it("keeps a colon later in a path", () => {
    expect(
      pathOf(
        string([
          textPiece(["/operations/"]),
          holePiece("id"),
          textPiece([":cancel"]),
        ]),
      ),
    ).toBe("/operations/{id}:cancel");
  });
});

describe("hostOf", () => {
  it("reads the host and port of an absolute URL", () => {
    expect(hostOf(text("https://API.Example.com/users?q=1"))).toBe(
      "api.example.com",
    );
    expect(hostOf(text("http://localhost:3000/users"))).toBe("localhost:3000");
    expect(hostOf(text("//cdn.example.org/a.js"))).toBe("cdn.example.org");
  });

  it("reads the host by hand when the URL parser rejects the text", () => {
    expect(hostOf(text("https://bad host.example.com/x"))).toBe(
      "bad host.example.com",
    );
    expect(hostOf(text("https://"))).toBeUndefined();
  });

  it("leaves out the user and password", () => {
    expect(hostOf(text("https://user:secret@db.example.com/x"))).toBe(
      "db.example.com",
    );
  });

  it("has no host for a relative URL or a local one", () => {
    expect(hostOf(text("/users"))).toBeUndefined();
    expect(hostOf(text("users/1"))).toBeUndefined();
    expect(hostOf(text("data:text/plain,hi"))).toBeUndefined();
    expect(hostOf(constant(1))).toBeUndefined();
  });

  it("writes a piece of the authority it could not read as a hole", () => {
    expect(
      hostOf(
        string([
          textPiece(["https://"]),
          holePiece("tenant"),
          textPiece([".example.com/orders/"]),
          holePiece("id"),
        ]),
      ),
    ).toBe("{tenant}.example.com");
    expect(
      hostOf(string([holePiece("base"), textPiece(["/orders"])])),
    ).toBeUndefined();
    expect(
      hostOf(string([holePiece("scheme"), textPiece([":"]), holePiece("url")])),
    ).toBe("{scheme}:{url}");
  });

  it("reads a literal host written before a hole in the path", () => {
    expect(
      hostOf(
        string([
          textPiece(["https://www.example.net/search?q="]),
          holePiece("q"),
        ]),
      ),
    ).toBe("www.example.net");
  });
});

describe("statedRequestPath", () => {
  it("keeps a path with text in it", () => {
    expect(statedRequestPath("/orders/{id}", undefined)).toBe("/orders/{id}");
    expect(statedRequestPath("{base}/orders", undefined)).toBe("{base}/orders");
    expect(statedRequestPath("/", undefined)).toBe("/");
  });

  it("drops a path made only of holes and slashes when no host was read", () => {
    expect(statedRequestPath("{url}", undefined)).toBeUndefined();
    expect(statedRequestPath("{base}{path}", undefined)).toBeUndefined();
    expect(statedRequestPath("{base}/{path}", undefined)).toBeUndefined();
    expect(statedRequestPath("/{id}", "{host}:{port}")).toBeUndefined();
    expect(statedRequestPath("/{id}", "{host}")).toBeUndefined();
  });

  it("keeps a path made only of holes at a host suss read some of", () => {
    expect(statedRequestPath("/{kid}", "keys.example.com")).toBe("/{kid}");
    expect(statedRequestPath("/{kid}", "keys.{region}.example.com")).toBe(
      "/{kid}",
    );
    expect(statedRequestPath("/{id}", "localhost:{port}")).toBe("/{id}");
  });

  it("has no path to keep when the URL had none", () => {
    expect(statedRequestPath(undefined, "keys.example.com")).toBeUndefined();
  });
});

describe("requestUrlOf", () => {
  it("tells the empty string from a value suss could not read, though neither has a path or a host", () => {
    expect(requestUrlOf(text(""))).toEqual({
      path: undefined,
      host: undefined,
      empty: true,
    });
    expect(requestUrlOf(hole("RELAY_URL"))).toEqual({
      path: undefined,
      host: undefined,
      unreadName: "RELAY_URL",
    });
    expect(requestUrlOf(text("/orders"))).toEqual({
      path: "/orders",
      host: undefined,
    });
  });

  it("gives the name of a URL that is one unread value, or of the value a default was taken over, and none when the source gives none", () => {
    expect(requestUrlOf(overUnread(text("/"), "BASE_PATH"))).toEqual({
      path: "/",
      host: undefined,
      tookDefault: true,
      unreadName: "BASE_PATH",
    });
    expect(requestUrlOf(string([holePiece("BASE_PATH")]))).toEqual({
      path: "{BASE_PATH}",
      host: undefined,
    });
    expect(requestUrlOf(overUnread(text("/api")))).toEqual({
      path: "/api",
      host: undefined,
      tookDefault: true,
    });
  });

  it("gives the holes in the path that are environment variables, and leaves out one in the host or the query", () => {
    const variable = (name: string) => environmentHole(name);
    const url = written([
      text("https://"),
      variable("HOST"),
      text("/api/"),
      variable("AREA"),
      text("/"),
      hole("id"),
      text("?key="),
      variable("KEY"),
    ]);
    expect(requestUrlOf(url)).toMatchObject({
      path: "/api/{AREA}/{id}",
      fromEnvironment: ["AREA"],
    });
    expect(
      requestUrlOf(written([text("/api/"), hole("id")])).fromEnvironment,
    ).toBeUndefined();
  });

  it.each<[string, (area: Value) => Value]>([
    [
      "joined from a list",
      (area) => joined(sequence([area]), text("/"), STRINGS_ONLY),
    ],
    [
      "joined from a list that may not have it",
      (area) =>
        joined(
          {
            kind: "sequence",
            items: [
              { value: text("/api"), presence: "one" },
              { value: area, presence: "optional" },
            ],
          },
          text("/"),
          STRINGS_ONLY,
        ),
    ],
    [
      "that two branches give",
      (area) =>
        join(
          written([text("/a/"), area]),
          written([text("/a/"), hole("AREA")]),
        ),
    ],
    [
      "that one branch leaves out",
      (area) => join(written([text("/a"), area]), text("/a")),
    ],
  ])("still knows an environment variable in a path %s", (_, around) => {
    expect(environmentPartsOf(around(environmentHole("AREA")))).toEqual([
      "AREA",
    ]);
    expect(environmentPartsOf(around(hole("AREA")))).toEqual([]);
  });

  it("asks where a hole comes from only when somebody wants to know, and about both that two branches give", () => {
    const asked: string[] = [];
    const read = (name: string, isOne: boolean): Value =>
      written([
        text("/a/"),
        askedOfEnvironment(hole(name), () => {
          asked.push(name);
          return isOne;
        }),
      ]);
    const either = (area: boolean, zone: boolean) =>
      join(read("AREA", area), read("ZONE", zone));

    expect(pathOf(either(true, true))).toBe("/a/{AREA}");
    expect(asked).toEqual([]);
    expect(environmentPartsOf(either(true, false))).toEqual(["AREA"]);
    expect(environmentPartsOf(either(false, true))).toEqual(["AREA"]);
    expect(environmentPartsOf(either(false, false))).toEqual([]);
  });

  it("takes a value with its slashes escaped as one segment", () => {
    const area = written([environmentHole("AREA")]);
    const path = written([text("/a/"), withSlashesEscaped(area)]);

    expect(environmentPartsOf(path)).toEqual([]);
    expect(pathOf(path)).toBe("/a/{AREA}");
    expect(withSlashesEscaped(constant(1))).toEqual(constant(1));
  });
});

describe("pathIsOnlyHoles", () => {
  it("is true only for a path with a hole and nothing but slashes beside it", () => {
    expect(pathIsOnlyHoles("{a}/{b}")).toBe(true);
    expect(pathIsOnlyHoles("/")).toBe(false);
    expect(pathIsOnlyHoles("/orders/{id}")).toBe(false);
  });
});

describe("hole joined with a query string", () => {
  it("marks a trailing hole optional in a request path when one branch starts with ? or #", () => {
    const builtQuery = written([text("?"), hole("params")]);
    const qsLeft = join(
      unaskedHole("queryString", () => true),
      builtQuery,
    );
    const qsRight = join(text("#top"), markedMayStartQuery(qsLeft));
    const qsAlike = join(
      qsRight,
      unaskedHole("queryString", () => true),
    );
    const qsChain = join(hole("other"), qsAlike);
    const emptyBranch = join(hole("id"), text(""));
    const numberBranch = join(hole("id"), constant(1));

    expect(pathOf(written([text("/api/links/export"), qsLeft]))).toBe(
      "/api/links/export{queryString?}",
    );
    expect(pathOf(written([text("/api/links/export"), qsChain]))).toBe(
      "/api/links/export{other?}",
    );
    expect(routePatternOf(written([text("/api/links/export"), qsLeft]))).toBe(
      "/api/links/export{queryString}",
    );
    expect(pathOf(written([text("/api/"), qsLeft, text("/items")]))).toBe(
      "/api/{queryString}/items",
    );
    expect(pathOf(written([text("/api/links/"), emptyBranch]))).toBe(
      "/api/links/{id}",
    );
    expect(pathOf(written([text("/api/links/"), numberBranch]))).toBe(
      "/api/links/{id}",
    );

    const inlineJoin = join(
      string([textPiece(["/api/links/export"]), holePiece("qs")]),
      string([
        textPiece(["/api/links/export"]),
        textPiece(["?a=", "#b="]),
        holePiece("params"),
      ]),
    );
    expect(pathOf(inlineJoin)).toBe("/api/links/export{value?}");

    const twoHoles = join(
      written([text("/api/links/export"), qsLeft]),
      written([text("/api/links/export"), hole("other")]),
    );
    expect(pathOf(twoHoles)).toBe("/api/links/export{queryString?}");

    const envMarked = askedOfEnvironment(qsLeft, () => true);
    const unaskedMarked = join(
      markedMayStartQuery(unaskedHole("queryString", () => true)),
      constant(1),
    );
    const bothUnasked = join(
      markedMayStartQuery(unaskedHole("queryString", () => true)),
      unaskedHole("queryString", () => false),
    );
    const emptyPieces = join(hole("id"), string([]));
    expect(pathOf(written([text("/api/export"), envMarked]))).toBe(
      "/api/export{queryString?}",
    );
    expect(pathOf(written([text("/api/export"), unaskedMarked]))).toBe(
      "/api/export{queryString?}",
    );
    expect(pathOf(written([text("/api/export"), bothUnasked]))).toBe(
      "/api/export{queryString?}",
    );
    expect(pathOf(written([text("/api/links/"), emptyPieces]))).toBe(
      "/api/links/{id}",
    );
  });
});
