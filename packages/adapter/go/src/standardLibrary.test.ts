import { describe, expect, it } from "vitest";

import {
  goReleaseOf,
  libraryTypeText,
  standardLibraryMethodsOf,
  standardLibraryTypesWith,
} from "./standardLibrary.js";

describe("the standard library a module sees", () => {
  it("is the release its go line asks for, Go 1.16 with no go line, and the newest with no module", () => {
    expect(goReleaseOf({ goVersion: "1.22" })).toBe(22);
    expect(goReleaseOf({ goVersion: "1.21.4" })).toBe(21);
    expect(goReleaseOf({ goVersion: "1.23rc1" })).toBe(23);
    expect(goReleaseOf({ goVersion: "1" })).toBe(0);
    expect(goReleaseOf({ goVersion: null })).toBe(16);
    expect(goReleaseOf(null)).toBeGreaterThanOrEqual(27);
  });

  it("has a type's methods with their parameter counts, the ones a later release added left out", () => {
    expect(standardLibraryMethodsOf("sync", "WaitGroup", 24)).toEqual(
      new Map([
        ["Add", 1],
        ["Done", 0],
        ["Wait", 0],
      ]),
    );
    expect(standardLibraryMethodsOf("sync", "WaitGroup", 25)?.get("Go")).toBe(
      1,
    );
  });

  it("lists the types with a method of a name, without a later release's or those in packages for tests", () => {
    const names = (method: string, release: number): string[] => [
      ...standardLibraryTypesWith(new Set([method]), release).keys(),
    ];

    expect(names("Do", 22)).toContain("net/http.Client");
    expect(names("OpenRoot", 23)).not.toContain("os.Root");
    expect(names("OpenRoot", 24)).toContain("os.Root");
    expect(names("Result", 22)).not.toContain(
      "net/http/httptest.ResponseRecorder",
    );
    expect(names("Helper", 22)).toEqual([]);
  });

  it("writes a type and another name for it one way, and two types with one name two ways", () => {
    expect(libraryTypeText("os", "FileInfo")).toBe("io/fs.FileInfo");
    expect(libraryTypeText("encoding/json", "RawMessage")).toBe(
      libraryTypeText("encoding/json/jsontext", "Value"),
    );
    expect(libraryTypeText("encoding/json", "Options")).toBe(
      libraryTypeText("encoding/json/v2", "Options"),
    );
    expect(libraryTypeText("strings", "Reader")).toBe("strings.Reader");
    expect(libraryTypeText("bytes", "Reader")).toBe("bytes.Reader");
    expect(libraryTypeText("github.com/google/uuid", "UUID")).toBe(
      "github.com/google/uuid.UUID",
    );
  });

  it("lists the methods a type gets from a field it embeds", () => {
    expect(
      standardLibraryMethodsOf("bufio", "ReadWriter", 22)?.get("ReadString"),
    ).toBe(1);
  });

  it("has an interface's methods, with no type for it before the release it came in", () => {
    expect([
      ...(standardLibraryMethodsOf("testing", "TB", 22)?.keys() ?? []),
    ]).toContain("Helper");
    expect(standardLibraryMethodsOf("sync/atomic", "Pointer", 18)).toBeNull();
    expect(standardLibraryMethodsOf("sync/atomic", "Pointer", 19)?.size).toBe(
      4,
    );
  });

  it("has a type with no methods as one with none, and no type the library does not declare", () => {
    expect(standardLibraryMethodsOf("os", "ProcAttr", 22)?.size).toBe(0);
    expect(standardLibraryMethodsOf("sync", "Nothing", 22)).toBeNull();
    expect(
      standardLibraryMethodsOf("github.com/acme/rest", "Repository", 22),
    ).toBeNull();
  });

  it("gives an alias the methods of the type it is another name for, from the release the type had them in", () => {
    expect(standardLibraryMethodsOf("os", "FileInfo", 1)?.get("Mode")).toBe(0);
    expect(standardLibraryMethodsOf("os", "FileMode", 15)?.has("Type")).toBe(
      false,
    );
    expect(standardLibraryMethodsOf("os", "FileMode", 16)?.has("Type")).toBe(
      true,
    );
  });
});
