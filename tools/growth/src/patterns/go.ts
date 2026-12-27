import type { Pattern } from "../types.js";

function range(n: number): number[] {
  return Array.from({ length: n }, (_, index) => index);
}

export const GO_PATTERNS: readonly Pattern[] = [
  {
    id: "routers-in-fields/go",
    family: "routers-in-fields",
    language: "go",
    description:
      "N routers kept in the fields of one struct, each with a route that a method registers, and middleware on one of them.",
    packs: ["gorilla-mux"],
    baseN: 75,
    // suss doesn't find the function passed to a router kept in a field yet.
    expects: (n) => ({ handlers: n, middleware: 0 }),
    generate: (n) => ({
      "go.mod": [
        "module example.com/app",
        "",
        "go 1.22",
        "",
        "require github.com/gorilla/mux v1.8.1",
        "",
      ].join("\n"),
      "main.go": [
        "package main",
        "",
        "import (",
        '\t"net/http"',
        "",
        '\t"github.com/gorilla/mux"',
        ")",
        "",
        "type Routes struct {",
        ...range(n).map((i) => `\tRouter${i} *mux.Router`),
        "}",
        "",
        "type API struct {",
        "\tRoutes *Routes",
        "}",
        "",
        "func list(w http.ResponseWriter, r *http.Request) {",
        "\tw.WriteHeader(http.StatusOK)",
        "}",
        "",
        "func logged(next http.Handler) http.Handler {",
        "\treturn http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {",
        "\t\tnext.ServeHTTP(w, r)",
        "\t})",
        "}",
        "",
        "func (api *API) middleware() {",
        "\tapi.Routes.Router0.Use(logged)",
        "}",
        "",
        ...range(n).flatMap((i) => [
          `func (api *API) add${i}() {`,
          `\tapi.Routes.Router${i}.HandleFunc("/items", list).Methods("GET")`,
          "}",
          "",
        ]),
        "func main() {",
        "\troot := mux.NewRouter()",
        "\tapi := &API{Routes: &Routes{}}",
        ...range(n).map(
          (i) =>
            `\tapi.Routes.Router${i} = root.PathPrefix("/r${i}").Subrouter()`,
        ),
        "\tapi.middleware()",
        ...range(n).map((i) => `\tapi.add${i}()`),
        '\thttp.ListenAndServe(":80", root)',
        "}",
        "",
      ].join("\n"),
    }),
  },
];
