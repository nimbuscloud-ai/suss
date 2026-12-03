# Go adapter design

The rules this package follows when it lays out a Go project: which
files it reads, which of them are test code, where an import's code
is, which declaration each name refers to, what each expression is,
and how a struct tag is read. The [README](./README.md) says what the
package is for.

## Which files are read

`discoverGoProject` walks the project root. A folder with a `go.mod`
starts a module, and every `.go` file below it belongs to that module
until another `go.mod` starts a new one. A package is a folder. Its
import path is the module path followed by the folder's path below the
module root. The `_test.go` files of a folder that declare
`package x_test` are a separate package to the go command, and are
grouped with the folder's other files here.

The walk leaves out what the go command leaves out when it matches
`./...`:

- folders and files whose names start with `.` or `_`,
- every folder named `vendor`, so vendored copies of other modules are
  never read as the project's own code,
- the folders a go.mod `ignore` line gives. `ignore ./web` is the `web`
  folder below the module root, and `ignore web` is a folder named
  `web` at any depth in the module.

It also leaves out `node_modules`, which the go command does not skip,
because a frontend in the same repository can install packages that
ship `.go` files. Symbolic links are not followed.

It keeps `testdata`, which the go command never builds, and marks every
file in it as test code. A `go.mod` inside `testdata` still starts a
module, so the files there resolve their imports against it.

A file with a build constraint such as `//go:build linux` is read like
any other file. Every variant of a function written for different
platforms is read.

A `go.work` file at the root lists the workspace's modules. Each `use`
line has to point at a module the walk found. One that points elsewhere,
such as a folder above the root, is reported in `unread` and left out of
the workspace. A go.mod with no `module` line, or one that cannot be
read, is reported the same way, and its files belong to no module.

## Which files are test code

A file is test code for one of three reasons.

- `testName`: the names suss counts as test code in every language,
  through `isTestFile` in `@suss/behavioral-ir`. For Go that is a
  `_test.go` file, a folder such as `testing` anywhere, and a `test`
  folder at the top of the project or at the top of the file's module.
- `testdata`: the file is under a `testdata` folder.
- `fixtures`: the file is in a package under a `fixtures` folder that no
  production file imports. A webhook integration can keep sample
  handlers in `webhooks/fixtures`, which only the package's tests
  import. Those handlers register routes, and the checker must not pair
  them with production clients.

The first two need only the path. The third needs each file's imports,
so it is computed by `testCodeIn`, after the files are parsed. Each
fixtures package starts as test code, and one that a production file
imports stops being test code, repeated until nothing changes. A
fixtures package imported only by another fixtures package that tests
import stays test code, and so does one nothing imports.

The rule is limited to `fixtures` folders on purpose. Across seven
public Go apps, the packages that only test code imports included the
packages a plugin SDK publishes for other repositories, a public plugin
API, and an app's own API client. Treating every package only tests
import as test code would have dropped each of those.

A generated mock outside a `_test.go` file is not test code by these
rules.

## How an import resolves

`resolveImport(path, from, graph)` returns one of five kinds of target
for an import written in a file of module `from`:

- `local`: a folder in the project, with how it was reached:
  - `module`: a package of `from` itself,
  - `workspace`: a package of another member of the go.work that lists
    `from`,
  - `replace`: a folder a `replace` line points to,
  - `repository`: a package of another module in the repository, whose
    path the importing go.mod requires.
- `external`: a module go.mod requires, with the version it requires
  and the package's folder below that module. When a `replace` line
  swaps in another module, `replacedBy` gives it, and `module` stays the
  path the code imports, which is the path a pack matches.
- `standard`: the standard library.
- `cgo`: `import "C"`.
- `unlisted`: a path with a domain that no go.mod in reach requires.
  A file behind a build tag that imports a private repository missing
  from go.mod resolves here, and so does a file in `testdata` written
  for an older GOPATH layout.

The resolver collects every module path that could provide the import:
the main modules (`from`, or every member of its workspace), the
modules `replace` lines replace, and the modules their go.mod files
require. It takes the longest of those that is a prefix of the import
path, as the go command does. Then it checks the sources in this
order: a main module, a `replace` line (go.work's before any go.mod's),
another module in the repository with that path, and the requirement.
A path no module provides is `standard` when its first element has no
dot, and `unlisted` otherwise.

When several workspace members require one module, the version is the
highest of them, which is the version minimal version selection picks.
A `replace` line written with a version on its left applies only when
that version is the one selected.

### Where this differs from the go command

Resolving to `repository` is not what the go command does without a
go.work file. It would download the required version from the module
proxy. suss reads the copy in the checkout instead, because a
repository that keeps a client module beside its server usually builds
them together through a go.work file that is not committed, and the
copy in the checkout is the code a reader of the repository sees. When
two modules in the repository have the same path, the resolver does not
pick one, and the import resolves as `external`.

Nothing here reads the module cache or `go.sum`, so an `external`
package is known by its module path, its version and its folder below
the module, and nothing more.

## Which declaration a name refers to

`readGoFiles` parses every file the walk found, and `emitGoFacts` states
the facts `@suss/resolution` reads to follow a name to its declaration.
A file that cannot be read or parsed, or has no package clause, goes in
`unread` with the reason, and every other file is still read.

### Keys

| What | Key | Example |
|---|---|---|
| A package | its folder | `/app/store` |
| Another package clause in the folder | the folder, `@`, the name | `/app/store@store_test` |
| A package-level name | the package, `#`, the name | `/app/store#Open` |
| An import | the file, `#`, the name it binds | `/app/web/web.go#chi` |
| A name declared in a function | the scope's node, `#`, the name | `/app/web/web.go:120-480#repo` |

When a folder has more than one package clause, the one its importers
get is keyed on the folder: not an external test package, then the one
with the most production files, then the one named after the folder.

A function's parameters and the names its body declares share one
scope, keyed on the function. Every other block opens a scope, and so
do `if`, `for`, `switch` and `select` statements and each case clause.
A name is in scope from the end of the statement that declares it, so
in `repo := repo.Group("")` the `repo` on the right is the outer one.
A type switch declares its alias again in each clause.

A read is looked up in this order: the scopes around it, the package,
the file's imports, Go's universe block, then dot imports.

### Imports

An import binds its alias. Without one it binds the package clause name
of the package it resolves to, when suss read that package, and
otherwise the name goimports assumes from the path: the last element,
or the one before it when the last is a major version such as `v5`,
without a `go-` prefix, cut at the first character that is not part of
an identifier. `gopkg.in/yaml.v3` binds `yaml`.

`pkg.Name` is a property read off the import. The import is stated as a
whole-package import of its path, and also of the package in the run it
resolves to. So `chi.NewRouter` comes from `github.com/go-chi/chi/v5`'s
`NewRouter`, which a pack matches, and `store.Open` reaches the `Open`
the store package declares.

A blank import binds nothing. A dot import brings in the capitalized
names of a package in the run. For a package outside the run, suss
cannot list the names, so a name nothing else declares is taken from
the dot import only when the file has one such import.

Each import is also stated as `importsModule(file, path)`, as Python
states it, for a pack that asks whether a file imports its library.

### Build constraints

Files for different platforms, such as `open_unix.go` and
`open_windows.go`, can each declare `Open`. Every declaration stays a
candidate. A read of `Open` reaches each of them, and the package
exports each of them. A variable declared in both gets each value, with
`writesAllStated` when every declaration states one.

### Test code

A read in production code never resolves to a declaration in test
code. A read in test code can resolve to production code.

A package's production names are keyed on the package. When test files
of the package declare names too, those go in a second view keyed on
the package and `@tests`, which also re-exports every production name.
A test file reads a name through the view when test code declares it,
and through the package otherwise.

Go builds a package's `_test.go` files only into that package's own
tests. So an import from a test in the same folder, such as the
external `store_test` package, sees the view, and every other importer
sees the package. Production code that imports a package made only of
test code, such as a `testing` folder, gets nothing from it.

A test that assigns a production package variable, such as a clock it
swaps out, keeps that write to itself. Production reads of the variable
never see it, and neither do test reads, which costs a test a value it
set.

A method that a test file declares on a production type is still a
member of that type. Go lets only test code call it.

### Methods, fields and embedding

A method is a member of its receiver's type, whichever file of the
package declares the type, whether the receiver is a pointer or a
value. Its receiver is the instance the method is called on. A struct
field is a member with its declared type as `instanceOf`, so a method
read off `s.repo` finds the method of the field's type. An interface's
methods are members of the interface.

An embedded field is a member under its type's name, and a base the
struct `extends`, since Go promotes its fields and methods. Each base is
also stated by the text it is written with, such as `http.Handler`, for
a pack that matches a library base.

Go takes the shallowest member with a name. When the struct has a field
or method of the same name as one it would promote, a read steps to
both, and the shared `readsOverridden` rule says the promoted one is
hidden.

A function or a type is exported as its declaration. A variable, a
constant or an alias is exported as its key, whose writes say what it
has.

## What an expression is

The facts also say what each expression is, so a read off a call's
result, a literal, an index or a receive finds the member it reads.

### Calls

A call is a written value with its callee, its arguments by position,
and the function it is written in. `f(xs...)` counts its arguments but
passes nothing at a position, since xs is many values. A conversion
`T(x)`, `new(T)` and `make([]T, n)` are calls of the type.

The grammar parses `new(x)` as `new` of a type, and `cfg.Timeout` in
`new(cfg.Timeout)` as a type from a package, even when x and cfg are
values. What the name refers to decides: `new(x)` of a value is that
value, and `new(cfg.Timeout)` with cfg a variable reads Timeout off it.

The grammar also parses `handlers[kind](id)` the way it parses
`Pair[int](id)`. When the name before the brackets is a variable and
the one name inside is not a type, it is an index read, and the call is
a call of the entry it reads.

### What a function gives back

A function's declared result type is stated as `returnsClass`, the way
the Python adapter states a return annotation. A call's value is then
one of that type, even when the body returns something suss cannot
type. Several results are one object, keyed on the result list, with
each result under its position and of its declared type.

Each `return` states what it gives back. Several values are a sequence
object with each value under its position. A bare `return` gives back
the named results.

In `a, b := f()`, a reads member `0` off the call and b reads member
`1`, so each has the type of the result at its position. In the
comma-ok forms, `v, ok := m[k]`, `x.(T)` and `<-ch`, v gets the value
and ok gets no value an expression states.

### Literals

A literal is a written value, and `nil` is one a later write is
expected to replace. A const spec with no value repeats the values of
the spec before it. When those use `iota`, which is different on each
line, each name is a value of its own.

`&Order{ID: id}` is a call of `Order`, as a construction is in every
adapter, with each keyed field as a member of that call. Its argument
count is the number of fields written, so `Order{}` is a construction
with no arguments. A slice, array or map literal is an object with
each element under its position, or under its key when the key is a
string or a number. An element under a key the program works out is an
entry under some key, and `computedKeyAt` says which expression
computes it. In `[]*User{{Name: "x"}}` the inner literal is a
construction of the type the outer one gives.

### Collections

A slice, array, map or channel type is an object whose members are its
element types:

| Member | Slice or array | Map | Channel |
|---|---|---|---|
| `range 0` | | the key | what it receives |
| `range 1` | the element | the value | |

A range clause gives each name the member at its position, an index
`m[k]` reads `range 1`, and a receive `<-ch` reads `range 0`. So each
of them has the element type the collection is declared with. A range
clause also states `elementOf` for the element, and `positionOf` for
the index beside it when the value ranged over is declared next to it
as a slice or an array.

An index under a key written out as a string or a number is
`readsEntry`. Under any other key it can be any entry the collection is
written with.

### Type assertions and type switches

`x.(*NotFound)` is one of `NotFound`. In a type switch, a clause of one
type gives the alias that type. A clause listing several types, `nil`,
or `default` gives the alias the value switched on.

### Comparisons and templates

A comparison states `compares` and `comparesWith` with its operator, so
`err == nil` and `err != nil` are known to be opposites.

`fmt.Sprintf` with a format written out is a template of parts and
holes, only when `fmt` is the import of the standard library's `fmt`.
Each verb takes the next argument, and `%%` is text. A format with a
verb that takes its argument by index, `%[1]d`, or its width from one,
`%*d`, or with more or fewer verbs than arguments, is not stated. A sum
of strings, `"/orders/" + id`, is a template too, stated on the
outermost `+` and only when a string literal is one of its operands.

### Writes to fields and entries

`job.Retries = 3` assigns the field. When job is a variable the
function declares, the function's writes to `job.Retries` are settled
the way a name's writes are, and the one left is a store through that
name. A write through a parameter, a receiver or a chain of fields is
an unplaced store, so a question about where a value goes still finds
it. `registry[name] = h` gives the registry an entry under some key.

## Struct tags

`src/tags.ts` reads a field's tag the way `reflect.StructTag` does. A
tag is `key:"value"` pairs separated by spaces, the first pair with a
key wins, and a pair written wrong ends the tag there. Every key is
parsed, and only `json` is read here; a pack reads `binding`, `gorm`
and the rest from the pairs.

`jsonFieldsOf` gives a struct's fields as `encoding/json` writes and
reads them:

- `json:"-"` leaves a field out, and `json:"-,"` gives it the JSON
  name `-`.
- A name with a character JSON names cannot have, such as a backslash,
  falls back to the field's own name.
- `,string` applies only to a field whose type comes down to a bool, a
  number or a string.
- An untagged embedded struct gives its fields to the struct around it.
  Of two fields with one name, the shallower wins, then the tagged one,
  and two at the same depth that are both tagged or both untagged are
  both dropped. A struct embedded twice at one depth drops its names.
- An unexported field is left out, but an unexported embedded struct is
  still read for the exported fields it gives.

Each field says whether a tag wrote its name. `encoding/json` matches a
key to a name without regard to case when it decodes, for every field.
An embedded type whose declaration the caller's resolver cannot find is
listed, since its fields are missing.

## What these facts leave out

- A call of an interface's method has no result type. The shared rule
  that types a call's value needs the callee to be a function, and an
  interface's method is not one.
- A call of a project function whose one result is a library type,
  `func open() *sql.DB`, has no type, since the shared rules follow a
  type only to a value's own `instanceOf`. Several results are an
  object in the run, so each still has its type.
- A write to another package's variable, `pkg.Var = x`, is not
  recorded.
- Go cannot spread a slice into a literal, and `append(xs, rest...)` is
  a call, so no Go source writes a spread entry.
- A type parameter has no type to read members off.
