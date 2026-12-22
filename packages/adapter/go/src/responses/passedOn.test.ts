import { afterEach, expect, it } from "vitest";

import { removePackProjects } from "../__fixtures__/packProject.js";
import {
  CONTEXT,
  MAKES_ERROR,
  NET_HTTP,
  ROUTER,
  sentByHandlers,
  WRITER,
} from "../__fixtures__/responseUnits.js";

afterEach(removePackProjects);

const sentByContext = (handlers: string) =>
  sentByHandlers(
    { "app/app.go": `package app\n\nimport "example.com/web"\n${handlers}` },
    "app/app.go",
    { terminals: [...ROUTER.terminals, MAKES_ERROR] },
    CONTEXT,
  );

it("reads an error that gets a name as sent when the next thing done with it is to return it", async () => {
  const found = await sentByContext(`
func check(c *web.Context) (int, error) {
	if c.Param("id") == "" {
		return 0, web.NewHTTPError(409, "no id")
	}
	return 1, nil
}

func inSwitch(c *web.Context) error {
	var n int
	var err error
	switch c.Param("kind") {
	case "one":
		n, err = check(c)
	default:
		err = web.NewHTTPError(400, "bad kind")
	}
	if err != nil {
		return err
	}
	return c.JSON(200, n)
}

func inElse(c *web.Context) error {
	var err error
	if c.Param("a") != "" {
		web.Log("a")
	} else if c.Param("b") != "" {
		err = web.NewHTTPError(422, "b").SetInternal(nil)
	}
	// Only the second case has an error.
	if err != nil {
		web.Log(err)
		return err
	}
	return c.JSON(200, nil)
}

func outOfLoop(c *web.Context) error {
	var err error
	for _, one := range c.All() {
		if one.IsBad {
			err = web.NewHTTPError(400, "bad")
			break
		}
	}
	if err != nil {
		return err
	}
	return c.JSON(200, nil)
}

func atOnce(c *web.Context) error {
	var err = web.NewHTTPError(404, "gone")
	return err
}

func asResult(c *web.Context) (err error) {
	if c.Param("a") == "" {
		err = web.NewHTTPError(400, "no a")
		return
	}
	return c.JSON(200, nil)
}
`);

  expect(found).toEqual({
    check: ['409 when c.Param("id") == ""'],
    inSwitch: [
      '409 when c.Param("kind") == "one", c.Param("id") == ""',
      '400 when not c.Param("kind") == "one"',
      '200 when c.Param("kind") == "one", not err != nil, not c.Param("id") == ""',
    ],
    inElse: [
      '422 when not c.Param("a") != "", c.Param("b") != ""',
      '200 when c.Param("a") != "", not err != nil',
      '200 when not c.Param("a") != "", not c.Param("b") != "", not err != nil',
    ],
    outOfLoop: [
      "400 when some iteration of: _, one := range c.All(), one.IsBad",
      "200 when not err != nil",
    ],
    atOnce: ["404 when always"],
    asResult: [
      '400 when c.Param("a") == ""',
      '200 when not c.Param("a") == ""',
    ],
  });
});

it("leaves an error in doubt when something else can be done with its name first", async () => {
  const found = await sentByContext(`
func replaced(c *web.Context) error {
	err := web.NewHTTPError(400, "bad")
	if c.Param("a") == "" {
		err = nil
	}
	if err != nil {
		return err
	}
	return c.JSON(200, nil)
}

func inHeader(c *web.Context) error {
	var err error
	switch err = web.NewHTTPError(400, "bad"); {
	default:
		err = nil
	}
	if err != nil {
		return err
	}
	return c.JSON(200, nil)
}

func fallsOn(c *web.Context) error {
	var err error
	switch c.Param("kind") {
	case "one":
		err = web.NewHTTPError(400, "bad")
		fallthrough
	case "two":
		err = nil
	}
	if err != nil {
		return err
	}
	return c.JSON(200, nil)
}

func goesOnInLoop(c *web.Context) error {
	var err error
	for _, one := range c.All() {
		if one.IsBad {
			err = web.NewHTTPError(400, "bad")
		}
	}
	if err != nil {
		return err
	}
	return c.JSON(200, nil)
}

func inLiteral(c *web.Context) error {
	err := web.NewHTTPError(400, "bad")
	web.Run(func() { err = nil })
	return err
}

func inField(c *web.Context) error {
	var out web.Result
	out.Err = web.NewHTTPError(400, "bad")
	return out.Err
}
`);

  for (const [name, branches] of Object.entries(found)) {
    expect([name, branches[0]]).toEqual([
      name,
      expect.stringMatching(/^400 \(in doubt\) when /),
    ]);
  }
});

it("leaves out an error that is only logged, or has a name of its own", async () => {
  const found = await sentByContext(`
func logged(c *web.Context) error {
	var missing = web.NewHTTPError(404, "logged")
	web.Log(missing)
	return c.JSON(200, nil)
}

func shadowed(c *web.Context) error {
	var err error
	if c.Param("a") == "" {
		err := web.NewHTTPError(400, "bad")
		web.Log(err)
	}
	if err != nil {
		return err
	}
	return c.JSON(200, nil)
}
`);

  expect(found).toEqual({
    logged: ["200 when always"],
    shadowed: ["200 when not err != nil"],
  });
});

it("lets what the function and its callers deferred respond ahead of the error they return", async () => {
  const found = await sentByHandlers(
    {
      "app/app.go": `package app

import (
	"net/http"

	"example.com/web"
)

func refuse(w http.ResponseWriter) error { return web.NewHTTPError(409, "no") }

func refuseLate(w http.ResponseWriter) error {
	defer w.WriteHeader(201)
	return web.NewHTTPError(409, "no")
}

func direct(w http.ResponseWriter, r *http.Request) error {
	defer w.WriteHeader(202)
	return web.NewHTTPError(400, "bad")
}

func throughHelper(w http.ResponseWriter, r *http.Request) error {
	defer w.WriteHeader(202)
	return refuse(w)
}

func helperFirst(w http.ResponseWriter, r *http.Request) error {
	defer w.WriteHeader(202)
	return refuseLate(w)
}

func unread(w http.ResponseWriter, r *http.Request) error {
	defer web.Finish(w)
	return web.NewHTTPError(400, "bad")
}

func unrelated(w http.ResponseWriter, r *http.Request) error {
	defer web.Unlock()
	return web.NewHTTPError(400, "bad")
}

func recovers(w http.ResponseWriter, r *http.Request) error {
	defer func() {
		if e := recover(); e != nil {
			http.Error(w, "broken", 500)
		}
	}()
	return web.NewHTTPError(400, "bad")
}
`,
    },
    "app/app.go",
    { ...NET_HTTP, terminals: [...NET_HTTP.terminals, MAKES_ERROR] },
    WRITER,
  );

  expect(found).toEqual({
    direct: ["202 when always"],
    throughHelper: ["202 when always"],
    helperFirst: ["201 when always"],
    unread: ["400 (in doubt) when always"],
    unrelated: ["400 when always"],
    recovers: ["500 when e != nil", "400 when not e != nil"],
  });
});
