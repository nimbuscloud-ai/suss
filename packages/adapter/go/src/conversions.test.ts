/**
 * A router converted to an interface, which is written the way a call of
 * a function is. suss tells the two apart by whether the program writes
 * the name as a type somewhere.
 */

import { describe } from "vitest";

import { reads } from "./__fixtures__/routeCases.js";

const program = (declared: string, body: string): string => `${declared}

func main() {
	root := chi.NewRouter()
	${body.split("; ").join("\n\t")}
	http.ListenAndServe(":80", root)
}`;

/** Shows that `chi.Router` is a type. */
const TAKES_ONE = "func health(r chi.Router) {}";

describe("a router converted to an interface", () => {
  reads([
    [
      "is the router when the library's type is written elsewhere",
      "chi",
      program(TAKES_ONE, 'on := chi.Router(root); on.Get("/a", list)'),
      ["GET /a list []"],
    ],
    [
      "is the router when a route is registered on the conversion",
      "chi",
      program(TAKES_ONE, '(chi.Router)(root).With(auth).Get("/a", list)'),
      ["GET /a list [auth]"],
    ],
    [
      "is the router when the type is the project's",
      "chi",
      program(
        "type Routes interface { Get(string, http.HandlerFunc) }",
        'on := Routes(root); on.Get("/a", list)',
      ),
      ["GET /a list []"],
    ],
    [
      "is the router when the type is another name for the library's",
      "chi",
      program(
        "type Routes = chi.Router",
        'on := Routes(root); on.Get("/a", list)',
      ),
      ["GET /a list []"],
    ],
    [
      "isn't the handler when the project's type has a method that runs it",
      "chi",
      program(
        `type failing func(w http.ResponseWriter, r *http.Request)

func (f failing) ServeHTTP(w http.ResponseWriter, r *http.Request) { f(w, r) }`,
        'root.Handle("/a", failing(list))',
      ),
      ["* /a list [failing?]"],
    ],
    [
      "is the router each call of a function passes",
      "chi",
      program(
        `func add(in *chi.Mux) { on := chi.Router(in); on.Get("/a", list) }\n\n${TAKES_ONE}`,
        'add(root); api := chi.NewRouter(); add(api); root.Mount("/api", api)',
      ),
      ["GET /a list []", "GET /api/a list []"],
    ],
    [
      "gives no path when nothing shows that the name is a type",
      "chi",
      program("", 'on := chi.Router(root); on.Get("/a", list)'),
      ["GET unread list []"],
    ],
    [
      "gives no path for one written in parentheses that nothing shows is a type",
      "chi",
      program("", '(chi.Router)(root).Get("/a", list)'),
      ["GET unread list []"],
    ],
    [
      "isn't what a function of the project gives back",
      "chi",
      program(
        `func Router(r chi.Router) chi.Router { api := chi.NewRouter(); r.Mount("/api", api); return api }`,
        'on := Router(root); on.Get("/a", list)',
      ),
      ["GET /api/a list []"],
    ],
  ]);
});
