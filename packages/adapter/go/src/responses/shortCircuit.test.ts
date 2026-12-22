import { afterEach, expect, it } from "vitest";

import { removePackProjects } from "../__fixtures__/packProject.js";
import { sentByHandlers } from "../__fixtures__/responseUnits.js";

afterEach(removePackProjects);

const HELPERS = `package app

import "net/http"

func notModified(w http.ResponseWriter, tag string) bool {
	if tag == "a" {
		w.WriteHeader(304)
		return true
	}
	return false
}

func refuse(w http.ResponseWriter) bool {
	w.WriteHeader(403)
	return true
}
`;

const sentBy = (handlers: string) =>
  sentByHandlers({ "app/app.go": `${HELPERS}${handlers}` }, "app/app.go");

it("lists what a helper after `&&` or `||` sends, and keeps the status of the paths past it certain", async () => {
  const found = await sentBy(`
func both(w http.ResponseWriter, r *http.Request) {
	if r.Method == "GET" && notModified(w, r.Host) {
		return
	}
	w.WriteHeader(200)
}

func either(w http.ResponseWriter, r *http.Request) {
	if r.Method == "PUT" || notModified(w, r.Host) {
		return
	}
	w.WriteHeader(200)
}

func negated(w http.ResponseWriter, r *http.Request) {
	if !(r.Method == "GET" && (r.Host != "" && notModified(w, r.Host))) {
		w.WriteHeader(200)
	}
}

func inName(w http.ResponseWriter, r *http.Request) {
	isDone := r.Method == "GET" && notModified(w, r.Host)
	if isDone {
		return
	}
	w.WriteHeader(200)
}
`);

  expect(found).toEqual({
    both: [
      '304 when r.Method == "GET", tag == "a"',
      '200 when not r.Method == "GET" && notModified(w, r.Host), !(r.Method == "GET") || !(tag == "a")',
    ],
    either: [
      '304 when not r.Method == "PUT", tag == "a"',
      '200 when not r.Method == "PUT" || notModified(w, r.Host), not tag == "a"',
    ],
    negated: [
      '304 when r.Method == "GET", r.Host != "", tag == "a"',
      '200 when !(r.Method == "GET" && (r.Host != "" && notModified(w, r.Host))), !(r.Method == "GET") || !(r.Host != "") || !(tag == "a")',
    ],
    inName: [
      '304 when r.Method == "GET", tag == "a"',
      '200 when not isDone, !(r.Method == "GET") || !(tag == "a")',
    ],
  });
});

it("ends a path at a helper after a test that always sends, and goes on where the test leaves it out", async () => {
  const found = await sentBy(`
func show(w http.ResponseWriter, r *http.Request) {
	if r.Host == "" && refuse(w) {
		return
	}
	w.WriteHeader(200)
}

func later(w http.ResponseWriter, r *http.Request) {
	if notModified(w, r.Host) && refuse(w) {
		return
	}
	w.WriteHeader(200)
}

func either(w http.ResponseWriter, r *http.Request) {
	if r.Host == "" || refuse(w) {
		w.WriteHeader(200)
	}
}

func onTheLeft(w http.ResponseWriter, r *http.Request) {
	if refuse(w) && r.Host == "" {
		return
	}
	w.WriteHeader(200)
}
`);

  expect(found).toEqual({
    either: [
      '403 when not r.Host == ""',
      '200 when r.Host == "" || refuse(w), r.Host == ""',
    ],
    onTheLeft: [
      '403 when refuse(w) && r.Host == ""',
      '403 when not refuse(w) && r.Host == ""',
    ],
    show: [
      '403 when r.Host == ""',
      '200 when not r.Host == "" && refuse(w), not r.Host == ""',
    ],
    later: [
      '304 when tag == "a"',
      '403 when notModified(w, r.Host), not tag == "a"',
      '200 when not notModified(w, r.Host) && refuse(w), not tag == "a", not notModified(w, r.Host)',
    ],
  });
});

it("leaves the status in doubt where the test can't say how often the helper ran", async () => {
  const found = await sentBy(`
func inLoop(w http.ResponseWriter, r *http.Request) {
	for _, tag := range r.TransferEncoding {
		if tag != "" && notModified(w, tag) {
			continue
		}
	}
	w.WriteHeader(200)
}

func inCase(w http.ResponseWriter, r *http.Request) {
	switch {
	case r.Method == "GET" && notModified(w, r.Host):
		return
	}
	w.WriteHeader(200)
}
`);

  expect(found.inLoop?.at(-1)).toBe("200 (in doubt) when always");
  expect(found.inCase?.at(-1)).toMatch(/^200 \(in doubt\) when /);
});
