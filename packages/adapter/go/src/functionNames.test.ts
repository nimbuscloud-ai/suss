import { afterAll, describe, expect, it } from "vitest";

import { packProject, removePackProjects } from "./__fixtures__/packProject.js";
import { functionsIn } from "./functionNames.js";

afterAll(removePackProjects);

describe("the names of a file's functions", () => {
  it("put a method's type in front, and number a literal inside the function around it", async () => {
    const at = await packProject({
      "main.go": `package main

var ready = func() {}

type Server struct{}

type List[T any] struct{}

func (s *Server) health() {
	func() { func() {}() }()
	func() {}()
}

func (l List[T]) add(one T) {}

func main() {
	func() {}()
}
`,
    });
    const [file] = at.files();
    const found = file === undefined ? [] : functionsIn(file.parsed.root);

    expect(found.map((one) => one.name)).toEqual([
      "func1",
      "Server.health",
      "Server.health.func1",
      "Server.health.func1.1",
      "Server.health.func2",
      "List.add",
      "main",
      "main.func1",
    ]);
    expect(found[1]?.path).toEqual(["Server", "health"]);
  });
});
