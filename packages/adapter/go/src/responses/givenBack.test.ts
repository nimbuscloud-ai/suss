/** Responses sent through something that was reached from the response object, by a field, a method or a helper. */

import { afterEach, expect, it } from "vitest";

import { removePackProjects } from "../__fixtures__/packProject.js";
import {
  CONTEXT,
  MAKES_ERROR,
  NET_HTTP,
  ROUTER,
  sentByHandlers,
} from "../__fixtures__/responseUnits.js";

afterEach(removePackProjects);

it("puts a response in doubt when the call that sends it gets something from the router's context", async () => {
  const found = await sentByHandlers(
    {
      "app/app.go": `package app

import (
	"net/http"

	"example.com/web"
)

func redirects(c *web.Context) {
	http.Redirect(c.Writer, c.Request, "/new", 303)
	c.JSON(201, nil)
}

func inOneBranch(c *web.Context) {
	if c.Param("id") == "" {
		http.Redirect(c.Writer, c.Request, "/new", 303)
		return
	}
	c.JSON(201, nil)
}

func byName(c *web.Context) {
	w := c.Writer
	http.Error(w, "no", 400)
}

func byMethod(c *web.Context) {
	http.Error(c.Response(), "no", 400)
}

func down(c *web.Context) {
	http.Error((c.Response().Writer).(http.ResponseWriter), "no", 400)
}

func elsewhere(c *web.Context) {
	http.Error(web.NewRecorder(), "no", 400)
	c.JSON(201, nil)
}

func droppedError(c *web.Context) {
	err := web.NewHTTPError(400, c.Param("id"))
	web.Log(err)
	c.JSON(201, nil)
}
`,
    },
    "app/app.go",
    { terminals: [...NET_HTTP.terminals, ...ROUTER.terminals, MAKES_ERROR] },
    CONTEXT,
  );

  const redirect = 'unread http.Redirect(c.Writer, c.Request, "/new", 303)';
  expect(found).toEqual({
    redirects: ["303 (in doubt) when always", "201 (in doubt) when always"],
    inOneBranch: [
      '303 (in doubt) when c.Param("id") == ""',
      '201 when not c.Param("id") == ""',
      `${redirect} (unread) when c.Param("id") == ""`,
    ],
    byName: [
      "400 (in doubt) when always",
      'unread http.Error(w, "no", 400) (unread) when always',
    ],
    byMethod: [
      "400 (in doubt) when always",
      'unread http.Error(c.Response(), "no", 400) (unread) when always',
    ],
    down: [
      "400 (in doubt) when always",
      'unread http.Error((c.Response().Writer).(http.ResponseWriter), "no", 400) (unread) when always',
    ],
    elsewhere: ["201 when always"],
    droppedError: ["201 when always"],
  });
});

it("sends what a method does when it is called on the writer a helper gives back", async () => {
  const found = await sentByHandlers(
    {
      "app/app.go": `package app

import "net/http"

type reply struct{ w http.ResponseWriter }

func (b *reply) writer() http.ResponseWriter { return b.w }

func asJSON(w http.ResponseWriter) http.ResponseWriter {
	w.Header().Set("Content-Type", "application/json")
	return w
}

func byBuilder(w http.ResponseWriter, r *http.Request) {
	b := &reply{w: w}
	b.writer().WriteHeader(400)
	w.WriteHeader(201)
}

func byFunction(w http.ResponseWriter, r *http.Request) {
	asJSON(w).WriteHeader(400)
	w.Write(nil)
}

func body(w http.ResponseWriter, r *http.Request) {
	asJSON(w).Write(nil)
	w.WriteHeader(400)
}
`,
    },
    "app/app.go",
  );

  expect(found).toEqual({
    byBuilder: ["400 when always"],
    byFunction: ["400 when always"],
    body: ["200 when always"],
  });
});
