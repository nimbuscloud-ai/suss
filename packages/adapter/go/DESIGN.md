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
platforms is read. One that only a test build compiles is read as test
code. When a file needs a custom tag, a declaration that another file
has for the ordinary build is left out (see "Build constraints" below).

A `go.work` file at the root lists the workspace's modules. Each `use`
line has to point at a module the walk found. One that points elsewhere,
such as a folder above the root, is reported in `unread` and left out of
the workspace. A go.mod with no `module` line, or one that cannot be
read, is reported the same way, and its files belong to no module. One
in `testdata` isn't reported, since a test can keep a broken go.mod
there on purpose.

## Which files are test code

A file is test code for one of four reasons.

- `testName`: the names suss counts as test code in every language,
  through `isTestFile` in `@suss/behavioral-ir`. For Go that is a
  `_test.go` file, a folder such as `testing` anywhere, and a `test`
  folder at the top of the project or at the top of the file's module.
- `testdata`: the file is under a `testdata` folder.
- `buildTag`: the file's build constraint needs a tag that only a test
  build sets, as `//go:build test` and `//go:build e2e && linux` do. Go
  has no list of those tags, so `buildConstraint.ts` has the names people
  use. A file for `test || dev` is production code, since a build with
  `dev` compiles it.
- `fixtures`: the file is in a package under a `fixtures` folder that no
  production file imports. A webhook integration can keep sample
  handlers in `webhooks/fixtures`, which only the package's tests
  import. Those handlers register routes, and the checker must not pair
  them with production clients.

The first two need only the path. The other two need the file parsed, so
`testCodeIn` works them out after that. Each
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
rules. Its types are marked apart, so that a call production code makes
through an interface never runs a mock: `mocks.ts` says which files are
mocks. A file is one when its header says mockery or MockGen generated
it, when it is in a `mocks` folder, or when its package is a test
helper. Go's convention calls a test helper after the package it helps
test with `test` after it, such as `storetest` beside `store`, or gives
it a name that starts with `test`, such as `testlib` or `testutils`. The
package before `test` has to be one in the same module or in the
standard library, so a package called `latest` stays production code.
Nothing else treats a mock as test code, so a production file that
imports one can still read what it declares.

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
A parameter is in scope in the body alone, so the type of
`user user.User` is read off the `user` package. A type switch declares
its alias again in each clause, after the types the clause lists.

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

A tag that the project makes up is different. Wire writes the same
function twice, and an ordinary `go build` compiles the second one:

```go
//go:build wireinject

func NewAPI() http.Handler { panic(wire.Build(newRouter)) }
```

```go
//go:build !wireinject

func NewAPI() http.Handler { return newRouter() }
```

An ordinary build has every custom tag off, while the platform, the
architecture, `cgo`, `unix` and the Go version can be anything. suss
leaves out a declaration that no such build can have when another file
of the package declares the same name and can be built. It does this
before it states any facts, so calls, units and routes all see one
function. The same goes for a method, a type and a variable. A group of
constants goes when every name in it is declared elsewhere.

Everything else in the file stays. A route that only an `enterprise`
file registers is still listed, because some build serves it. suss reads
`//go:build`, and the older `// +build` lines when a file has no
`//go:build`.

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
sees the package. A test build compiles a `buildTag` file into the
package itself, so when a package has one, a test in any folder sees the
view. Production code that imports a package made only of test code, such
as a `testing` folder, gets nothing from it.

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

Which types implement an interface is not written down in Go. A type
does when it has every method the interface lists, with the same
parameter and result types. The adapter marks an interface type and
states how many parameters each method and each method an interface
lists takes. For a method of a name some interface lists, it also states
how many results the method gives back, and the type at each position as
a text, `*/app/model.Item`. The text is the same in every file, whatever
the file calls the package and whichever alias it uses. An unexported
method belongs to the package that declares it, so the adapter states
that package too. The shared rules match the methods up by all of these.

These types get no text, so a method that differs only there still
matches, and the shared rules take a match on one of them to be in
doubt:

- a type parameter,
- a struct with fields or an interface with methods, written out in
  place,
- a type declared inside a function,
- an array whose size is a constant's name,
- a C type, since each package has its own copy of `C.int`,
- a name that nothing in the run declares.

A type from another module gets its import path and name. suss can't see
whether it is an alias there, so a method that takes the alias and one
that takes the type behind it don't match. For the standard library, the
aliases come from the same files as the table described below.

An embedded field is a member under its type's name, and a base the
struct `extends`, since Go promotes its fields and methods. Each base is
also stated by the text it is written with, such as `http.Handler`, for
a pack that matches a library base.

A base from a library has no declaration in the run, so the methods it
promotes are unknown, and a type that embeds one might implement any
interface. The standard library is the exception. Go publishes its whole
exported API, release by release, in the `api` folder of the Go source,
and `standardLibraryTypes.ts` is generated from those files by a script
in the repository's `scripts` folder. It lists every exported type with
its methods, their parameter counts and the release each came in. The
adapter states a standard library base as `libraryType`, with a
`libraryMethod` for each method the release in the module's `go` line
has, so a type that embeds it has known methods. A go.mod with no `go`
line asks for Go 1.16, as Go reads it. A base from any other library
stays unknown.

Code can also put a library value in a field typed with a project
interface, such as an `*http.Client` where the interface asks for `Do`.
The adapter states `libraryValueType` for each standard library type
with a method of a name some interface in the run lists, and the shared
rules use it to mark a followed call that may run the library's code. It
leaves out the packages for tests, such as `testing` and
`net/http/httptest`.

Go takes the shallowest member with a name. When the struct has a field
or method of the same name as one it would promote, a read steps to
both, and the shared `readsOverridden` rule says the promoted one is
hidden. The adapter also states `embeds` for an embedded field's type,
because Go differs from a language with classes in two ways. Two
embedded types can have a method of one name at different depths, and a
method can come from an interface in a field, `type Server struct{ Store }`.
The shared rules work out both from there.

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

`Handlers{"list": list}` is stated as a construction too, because
`Handlers` can be declared in a file or a library this file can't see.
Its elements are still under their keys, because a key written as a
string or a number can't be a struct's field. `writtenEntryAt` has a row
for each element of every literal.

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
written with, `choosesWrittenEntry`. The name a range clause gives each
element reads one the same way. So does a receive, whose entries are the
values sent on the channel: `ch <- f` states `holdsUnderKey(ch, f)`.

A range clause can also call what it goes over, as `for range walk` does
when `walk` is a function. The grammar doesn't tell the two apart, so
the clause is a call that the function around it makes, and `loopsOver`
says what it goes over. Neither is stated for a clause over a number, or
over a value declared as a collection next to it.

`len(handlers)` and `cap(handlers)` are stated without their argument,
since they never run or keep what is in `handlers`.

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
name. A write through a method's pointer receiver is the method's own
store, and the rules read it from every method of the type:

```go
func (s *Server) init()   { s.router = chi.NewRouter() }
func (s *Server) routes() { s.router.Get("/items", list) } // on that router
```

Two methods that each set the field give it two values, and a reader
that needs one has no answer. The rules don't order the methods, so a
method that runs before the write reads the value too. A write through a
receiver that isn't a pointer changes a copy. That one, and a write
through a parameter or a chain of fields, is an unplaced store, so a
question about where a value goes still finds it. `registry[name] = h`
gives the registry an entry under some key.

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

## What a value evaluates to

`src/values` lowers Go into the statements and expressions of
`@suss/values`, the value engine every adapter shares. `evaluatedValue`
runs the statements ahead of a node in its function and gives back
what the node comes to: a string or a number, a few of them, a template
with holes in it, or a hole.

```go
const apiPrefix = "/api/v1"

func routes(r *gin.Engine) {
	users := fmt.Sprintf("%s/users", apiPrefix)
	r.GET(users+"/:id", getUser)               // "/api/v1/users/:id"
	r.GET(path.Join(apiPrefix, "teams"), list) // "/api/v1/teams"
}

func getUser(c *gin.Context) {
	status := http.StatusOK
	if c.Param("id") == "" {
		status = http.StatusBadRequest
	}
	c.JSON(status, nil) // 200 or 400, with a fork on the test
}
```

`bindGoEvaluator(db, { files, facts })` binds the parsed files and the
facts `emitGoFacts` stated. A name declared outside every function, a
field and a call to a project function are then read through the
facts. A file read without them reads what its own functions write,
and those reads are holes.

There are two readers:

| Reader | Gives back | For |
|---|---|---|
| `evaluatedValue` | the value along the path to the node, joining the arms of a branch it can't settle | a route path, a status, a URL |
| `soundValueOf` | every value the node has in any run, or a hole when some run could give another | a claim that must be true in every run, such as an error being nil |

### Names

A local is read along the path to the node. A name declared outside
every function, or read through an import, is the expression the facts
say it was written as.

- A write in a test file is left out when the reader is in production
  code, so a test can't give production code a value.
- When files of one folder each declare the name, which only build
  constraints allow, the name has the value from each file.
- `iota` counts on through specs that repeat the one before.
- net/http's `Status*` names are their numbers.
- A field read through a receiver needs the place the receiver was
  built. Without it, the field is a hole named after the field.

Go lets a block declare a name its function already has, as
`if err := f(); err != nil` does. The first declaration of a spelling
in a function keeps it, and each later one gets its offset added, so
the engine keeps the two apart.

### Calls

| Call | Value |
|---|---|
| `fmt.Sprintf` with the format written out | a template; `%s`, `%v` and `%d` with no flags write a value the reader knows, and any other verb is a hole named after its argument |
| `fmt.Errorf`, `errors.New` | an error that is never nil |
| `path.Join`, `filepath.Join` | the joined path, cleaned the way `path.Clean` does; a hole keeps the slashes around it |
| `url.JoinPath` | the URL and a nil error, when the base is an absolute URL |
| `strings.Join` | the elements joined, when the reader knows the slice |
| `strconv.Itoa`, `strconv.FormatInt` | the number's digits |
| `len`, `append` | the length; the slice with the elements added |
| `string(x)`, `int(x)` and the other conversions | x, an integer type dropping the fraction |
| a conversion to a type the project declares, a generic type, a map or an interface | x |
| a function literal called in place, or a project function the facts settle on | its body, read with the arguments bound |

A row matches on the import path and the name, so a project function
called `Join` doesn't match `path.Join`. A body is read three calls
deep at most, and only when it has no loop. A method's receiver is not
bound while its body is read.

A call whose body isn't read is the expression the facts say its
function gives back. When the function returns `nil` on some path, or
returns a call whose function does, the call is a hole. The facts'
single answer sets `nil` aside as a placeholder that a later write
fills in. That is right for a variable and wrong for a function whose
last line is `return nil`. A chain of such calls more than four deep
counts as one that may give nil.

The engine lets go of what a call whose body it doesn't read is handed,
since the call may change it. The rows above and the builtins other
than `copy`, `delete`, `clear` and `close` only read their arguments, so
a map handed to `println` keeps its entries.

A `Sprintf` verb that takes its argument by index, `%[1]d`, or its
width from one, `%*d`, or a format whose verbs and arguments don't pair
up, leaves the whole string a hole. `url.JoinPath` on a relative base,
or on one with a query, is a hole too.

### Statements

| Go | Read as |
|---|---|
| `a, b := f()` | each name takes the result at its position |
| `a, b = b, a` | both values read before either is written |
| `x += 1`, `x++` | `x = x + 1` |
| `var` and `const` blocks | one declaration for each spec |
| `if init; cond` | the initializer, then the `if` |
| expression `switch` | a chain of `if`s, one for each case in the order Go tests them, with `default` as the last `else` |
| type `switch` | a branch with an arm for each clause, which never settles |
| `for` | a loop; a range clause binds its names in the body |
| `return` | the values given back; a bare `return` gives the named results |
| `panic`, `log.Fatal`, `os.Exit` | the path ends there |
| `defer` | skipped, or opaque when the function has named results, which the deferred call could change |
| `go`, a send, `break`, `continue` | skipped |

A call handed a local's address, as `json.Unmarshal(b, &v)`,
`row.Scan(&n)` and `flag.BoolVar(&on, ...)` are, can write the local
through it. After a statement that makes such a call, the local is a
hole, unless the call is a library row above or a builtin other than
`copy`, `delete`, `clear` and `close`. The address of a field or an
element works the same way, so after `parseBool(&c.debug, ...)` the
field `c.debug` is a hole. So does a local declared as a pointer, with
`&T{}`, `new(T)` or a pointer type, handed to the call as it is, as
`p` is in `fill(p)`. A method that takes a pointer
gets its receiver's address without an `&` in the source, so after
`m.enable()` or `o.inner.enable()` the receiver is a hole too. It keeps
its value when the facts find a method that takes the receiver by
value. A call written in a condition, as in
`if json.Unmarshal(b, &v) != nil`, is not looked at for this. A
function literal that hands a call a local declared as a pointer, with
`&T{}`, `new(T)` or a pointer type, makes every field of that local a
hole in its function, as a literal that writes one of its fields does,
since the literal can run before any read.

Go reads a variable written as a plain operand after the calls in the
same statement. In `return l.first, filter(l)`, the first value is
whatever `filter` left in `l.first`. A value in a `return`, or on the
right of `=` or `:=`, is a hole when it reads a local outside every call
and a call in the same statement may change that local.

A switch is a chain so that a case whose test settles picks its arm the
way an `if` does. The value switched on is bound once, and each case
compares it with each of its values. A case that ends in `fallthrough`
runs the next case's statements in its own arm. A `panic` that a
deferred `recover` in the same function stops is opaque, since the
function goes on to return.

A condition is always a `bool` in Go, so only `true` and `false`
settle a branch. Two `if`s, or two cases, that test the same thing
share a fork, so a path that takes an arm of the first takes the
matching arm of the second. A leading `!` is left out, so `if ok` and
`if !ok` share a fork too.

Two tests share a fork only when everything they read gives the same
value at both: literals, and variables the function declares and writes
once, whose address it never takes and which no function literal
changes. Each variable is spelled the way the engine binds it, so the
`err` of two `if err := f(); err != nil` statements are two variables
and two forks. A test that reads a field, an element or a call result,
or a variable written more than once, gets a fork of its own. A case
that falls through has no fork, since a path can't take its arm apart
from the next case's.

### Structs

A struct literal, `new(T)` and `var x T` give each field the code
doesn't write its zero value, as Go does. A field a literal leaves out
and one branch later sets reads as both values:

```go
d := &decision{id: id}
if ok {
	d.direct = true
}
return d.direct // false or true
```

The fields come from the type's declaration, which the facts find for
a type declared in the function, in the package or in another package
of the run, and for a generic type. A literal written inside another
one with its type left off, as in `[]decision{{id: "a"}}`, takes the
element type of the one around it. A named type declared as another
type has that type's zero value, so `var s status` is `""` when
`type status string`. A literal that lists its values by position
gives them to the fields in order.

The record stays open, so a field it doesn't list is a hole named
after the field, in four cases:

| Case | Because |
|---|---|
| the struct embeds another type | a field promoted from the embedded type isn't listed |
| the facts don't find the declaration, as for a type from the standard library or a module outside the run | the reader doesn't know the fields |
| a literal by position whose values don't match the fields one for one | the reader can't tell which value goes to which field |
| the facts gave the struct as the value a name was written as, such as a package variable's literal or the `new(T)` a helper returns | the reader reads it away from the path that wrote it, and a write to one of its fields after that is out of sight |

The last case covers a package variable set up in one function and
read in another:

```go
var Config = settings{}

func Setup(base string) { Config.BasePath = base }

func routes(e *gin.Engine) {
	e.GET(Config.BasePath+"/health", health) // "{BasePath}/health"
}
```

A field whose type is a type parameter, or a type the facts don't find,
is a hole named after the field. Structs nested more than six deep by
value are holes, so a broken file whose struct contains itself can't
loop.

The plain reader leaves a struct, a map or a slice that a function
built for a local unknown when a `return` inside an `if`, a `switch`
or a loop gives it back. The engine's plain run drops what an arm that
returns leaves behind, and reads the value it returned as the arms that
go on leave it. Without this, the caller below would read `grantID` as
`""` alone, and a write after the branch would show up in what the arm
gave back:

```go
b := basis{}
if caller == "root" {
	b.grantID = "root"
	return b // unknown to the caller
}
return b
```

The sound run keeps what each arm returned, so its reader is left as
it was.

### Every run

`soundValueOf` gives a hole wherever some run could give a value the
reader didn't see. A read of a local variable is a hole when:

| Case | Because |
|---|---|
| its address is taken | a write through the pointer is out of sight |
| a function literal writes it | the literal can run at any time |
| its function has a `goto` | the order of writes is unknown |
| a write is inside a loop, or in a statement the reader can't lower | the write may run any number of times |
| it was handed to a call that may change it, from that call on | the callee's writes are out of sight |

A call may change what it is handed unless it is one of the library
rows above, or a builtin other than `copy`, `delete`, `clear` and
`close`. It is handed the variable whose address it takes, the root of
a method call's receiver, and each argument that is a bare variable. A
slice passed by value stays settled, since the callee gets its own
copy of the length. A `go`, `defer` or send statement hands on every
local it mentions.

The sound reader also leaves a switch opaque when a clause falls
through or breaks out before its last statement, since the chain of
`if`s misses those paths. It joins a template only when the reader
knows one side is a string, and a path join with a hole in it is a
hole, since `path.Clean` could change the text around the hole.

The engine's sound reader reads only locals. A name declared outside
every function is a hole to it, a `const` included, and so is any field
or element. A route path built from a package constant is settled by
`evaluatedValue` and not by `soundValueOf`. A caller that knows what an
expression is, such as a parameter at one call, can pass its value in.

### What the values leave out

- A struct copied by value shares nothing with the original in Go, and
  the reader treats a copy as the same object.
- A `select` is opaque, so a read inside one of its cases doesn't run
  the statements before it and comes from the facts. The facts keep the
  one write they can follow, so after `text := ""` and an `if` that sets
  `text = loaded.(string)`, a test of `text` in the case reads `""`.
- A `return` inside a branch that gives back a parameter or what a call
  returned is still read as the arms that go on leave it. With `b` a
  parameter, `if g == nil { return b }` followed by `b.allowed = true`
  reads the early return's `allowed` as `true`.
- A `break` inside an `if` inside a case is not followed in the plain
  reader, so the statements after it count as run.
- `*p = v` makes `p` a hole, and the local `x` when `p := &x` declared
  it. A read through any other pointer to that variable still gives the
  value from before the write.
- `make` has no row, so a slice or a map it makes is a hole. The sound
  reader lets go of every argument of a call with no row, so `copy`
  makes its source a hole too.
- Arithmetic other than `+` and `-` has no row, and a variable a loop
  writes is a hole after the loop in both readers.
- A map literal stays open, since a key it doesn't list reads as a zero
  value, so its length is a hole.
- The plain reader misses a change a method makes to its receiver when
  the call is written in a condition, as in `if m.load() != nil`.
- The Go facts state no places where a value is built, so a read under
  a site gets nothing from them, and a field read through a receiver is
  a hole.
- In the plain reader, a hole plus a hole is read as two strings
  joined.
- A `var` spec with several names and one call reads the call once for
  each name.
- A read of the environment, such as `os.Getenv`, is a hole.
- A parameter is read as the one argument the facts settle on. When
  one caller passes a literal and another passes a value the facts
  can't follow, the facts set the second aside, and the parameter reads
  as the literal alone. With `allows(m.boundary)` in one function and
  `allows("")` in another, a test of `preset` inside
  `func allows(preset string)` settles on `""`. `attrs(cmd, nil)` and
  `attrs(cmd, field.Attrs)` read the second parameter as nil. The rule
  is in `@suss/resolution`, and Python's evaluator gives the same
  answer for the same calls.

## What a pack reads

A pack declared with `@suss/recognize` asks the ops in
`@suss/recognize/ops` about calls and values, and the ops ask the fact
source. Go's fact source reads the facts above and asks the
evaluator. `bindGoProject(db, project)` binds both once per database,
and `factSourceOf(db)` gives the one fact source a run shares.

A name has no node, so the fact source reads a name through the
expression it was written as. It reads an argument where the call
writes it, so a URL built from a loop variable evaluates with that
variable as a hole, and the route table's loop replay binds it by name
through `evaluatedWith`.

### The members Go states in its own words

| Member | What Go gives |
|---|---|
| `textOf` | The node's text, or the name for a name key. |
| `literalOf`, `writesNothing` | A string, number, rune or bool literal, through the evaluator. `nil` writes nothing. |
| `nameOf`, `evaluatedOf` | What the evaluator settles the value to. |
| `evaluatedWith` | The same, with each hole of a bound name filled in. |
| `argOf` | `nil`, a settled string, number or bool, a call with its arguments, or the expression as written. |
| `formOf` | `function` for a func literal, `object` for a struct or map literal, `name` for a key with no node, and `other` for the rest. Go has no list form. |
| `shapeOf`, `writtenItemsOf` | `object` for a struct or map literal, `list` for a slice or array literal, and a list's items. |
| `typeShapeOf` | The JSON shape of a value as written, or of the one type a name is declared as. |
| `encodedOf`, `decodedOf` | `json.Marshal`, `MarshalIndent` and `Unmarshal`, and `Encode` or `Decode` on what `json.NewEncoder` or `json.NewDecoder` built. |
| `spellsGlobal`, `callsGlobal` | The import path, then each member read off it: `os.Stdout`, `net/http.DefaultClient`. A builtin such as `panic` is called by its own name, and only where no name hides it. |
| `typedAs`, `valueTypedAs`, `declares` | The type a receiver or value is declared as, through a pointer, matched by the type's import path and name. |
| `constructedClass` | The type a project function named `New` or `NewX` returns. |
| `memberName` | Null for the members a range, an index, a receive or a multi-value result states. |
| `urlOf`, `fieldReadingOf`, `partsOf` | The value as the call writes it, through the evaluator, under one construction when the ops ask for one. |
| `importedFrom`, `importedAs`, `importSpecifierOf`, `declarationOf` | The import path a name is bound to, or that `things.Thing` reads `Thing` off, and the file and name the package declares it under. |
| `constructionSitesOf`, `writtenUnder` | The struct literals that build a method's receiver type. |
| `comesTo` | What the rules follow a value to, less the types it is an instance of, which the rules reach to find its methods. |
| `forksOf`, `takingArms`, `splatsOf`, `givesBack`, `anchorCalls` | As in the other languages. A variadic argument `rest...` is the splat. |
| `defaultedAt`, `fallbackOf` | The defaulted rule in `src/defaulted.ts`, which src/stdlib/README.md describes. A read is defaulted when one path a missing value takes gets past every failing exit, and its fallback is the value the program writes in its place. |

Go has no constructors. `T{..}` and `&T{..}` are a call to the type, so
the ops read `T` as the class constructed. A project function whose
name is `New` or starts with `New` and a capital constructs the `T` it
returns, as `T`, `*T` or `(T, error)`. A library's `New` function
returns a type the run can't see, so a pack lists it by its own name,
as `constructedFrom({ from: ["github.com/go-chi/chi/v5"], named:
["NewRouter"] })`.

A struct's JSON shape follows its tags, read as the struct tags section
above says: the tag's key replaces the field name, `omitempty` and `omitzero` make the
field optional, `-` drops it, `,string` makes it text, and an embedded
struct's fields join the outer one. `time.Time` is text and
`json.RawMessage` is unknown. A pointer may be null.

A Go function gives back its value before its error, so
`body, err := json.Marshal(v)` encodes `v` into `body`. `encodedOf`
follows a name to the call it is the first result of.

### The members Go leaves to the ops

| Member | Why Go leaves it out |
|---|---|
| `readsFilledIn`, `globalsReaching`, `handedReaching` | These follow a helper such as `getEnv(key, fallback)` to the keys its callers pass, and follow the output streams. Go doesn't state them yet, so an environment read inside such a helper has no variable name. |
| `positionalCount` | Go has no keyword arguments, so every argument is positional and the ops' own count is right. |
| `runtimePathOf` | The ops' default reads the path off `importedFrom` and the member reads, which `spellsGlobal` already spells. |
| `classNameOf`, `classKeyOf`, `classBodyCalls` | Go has no class body. A struct's methods are written outside it. |
| `dropped`, `returnedItemsOf` | Left unset, a router a function builds is never dropped and a call's returned collection says nothing. None of the Go packs planned so far reads either. |

`decodedInto` says what a decode fills, as
`json.NewDecoder(r.Body).Decode(&req)` fills `req`. A handler's
request body and a client's response body are both read through it.

A field that a response leaves out keeps its zero value, and the decode
goes on. So one struct often has the fields of both the good body and
the error body:

```go
var reply Reply // has Title and Error
json.NewDecoder(res.Body).Decode(&reply)
if res.StatusCode != http.StatusOK {
	return nil, errors.New(reply.Error)
}
return &reply, nil
```

The error branch needs `error`, because the code reads it there, and it
doesn't need `title`. The last branch returns the whole struct, and
another function may read any field of it or none. Each field is listed
there under `handedOn`, with the fields of a nested struct too. The
checker then doesn't report `error`, which the 404 has. It does report a
field that no response has, at low confidence. Passing the value to a
call and storing it count the same way, and `return reply.Data` needs
`data` and hands on the fields in it.

A function literal may run later or never, so a field it reads counts as
handed on as well. `reply.Data == nil` gives the value to nobody, so it
hands nothing on.

An index into a map, as in `reply["title"]`, isn't listed. Code that
decodes into a map usually tests each key with `v, ok := reply["title"]`,
and suss doesn't read that test yet.

Code asks whether the server sent a field by comparing it with its zero
value:

```go
text := reply.Message
if text == "" {
	text = reply.Error
}
return errors.New(text)
```

This needs `error` and copes without `message`. `presence.ts` gives the
shared rule in `@suss/extractor` the tests in front of a read, and
`defaulted.ts` says which way each one comes out on an empty value. It's
the same code that decides whether an environment read has a default. The
zero values are `""`, `0`, `nil`, a false bool and an empty `len`. The
test can be on the field or on a name it was assigned to, and
`cmp.Or(reply.Message, "failed")` counts as well.

A field that the code returns an error without is still needed, since
every call fails once the server renames it. A branch that returns an
error either way copes without it. The path reader settles only
`errors.New`, `fmt.Errorf` and `nil`, so an error such as `ErrMissing` or
`&APIError{}` counts as a failure for both of those rules, and so does
the result of a call. That means suss misses a renamed `id` when a
function returns an error without it and then ends in
`return save(reply.ID)`, because `save` may return an error too.

### The pack runner

`pack.ts` gives `@suss/recognize`'s runner what it needs to know about
Go, and the runner reads a pack's declarations over Go's facts. The Rust
adapter runs the same one. Go reads a pack's route tables itself, since
it follows routers further than the runner does:

- `goModuleOps(file, db)` is the module a pattern reads. Its exports
  are the package-level names the file declares, and its body calls are
  the calls outside every function, as in a package variable's value.
- `goRouteSets(files, packs, db)` composes each declared route table
  over every file. What a call in a test file says about a router that
  production makes is left out. When a table looks for the project functions a
  router is handed to, it first asks what the callees of every call in
  the program come to, in one question. A cache that replays one file's
  summaries would charge each of those callees with every file that
  question read. The cache for Go only has whole runs. Once it can
  replay part of one, ask for each callee by itself.
- `goDeclaredUnits(file, packs, db)` runs the declared discovery
  patterns.
- `goRequestsAt(call, file, packs, db)` runs the request hooks at a
  call.
- `goReadSites(fn)` lists a function's index, selector and call sites,
  and `goDeclaredEffectsAt(site, file, packs, db)` runs the invocation
  hooks at a call and the access hooks at every site.

A hook that throws finds nothing, and the failure goes on its pack's
tally. Terminals have their own reader, below.

### What a handler responds with

`goResponseBranches(fn, reading)` gives a handler one branch per path,
ending at the first response the path sends. The reading includes a
pack's terminals, which match a call by the position or role of the
parameter it is made on, as `w.WriteHeader(404)` on a handler's
`http.ResponseWriter`.

- A pack that lists a function under `functionCall` says it responds. In
  a handler, a call of one counts when it is passed the response object,
  as `http.Error(w, "no", 400)` is, or when the handler returns what it
  gives back, as `return web.NewHTTPError(400)` does. So
  `http.Error(recorder, "no", 400)` sends nothing. A function that
  returns something and also takes a writer goes under
  `parameterArgumentCall`, which asks for the response object.
- An error can get a name first, as in `err = web.NewHTTPError(400)`. Its
  status is certain when the next thing the handler does is return that
  name, at once or in an `if err != nil`. It's in doubt when the handler
  could do something else with the name first. A framework sends the
  error after the handler and its deferred calls are done, so a status
  that a deferred call sends wins.
- The status comes from the evaluator, and the body from the fact
  source, including what an encoder built on the writer encodes.
- A status written earlier on the path, as `w.WriteHeader(201)` before
  `w.Write(b)`, is the status sent. When a path writes more than one,
  the terminal's `statusFrom` says which one the library keeps. For
  net/http that is the first, and `w.WriteHeader` sends it there and
  then, so `http.Error(w, "no", 500)` after it sends the 201 too.
- A pack lists the methods that send whatever status was set so far under
  `flushes`. After `w.(http.Flusher).Flush()` on a path that set none,
  the response is a 200, and `w.WriteHeader(500)` is too late.
- A helper the writer is passed to is read where it is declared, up to
  eight calls deep, when the call has one target. A function literal
  passed to a helper is read where it is written.
- A helper is read without its caller. A status it takes from a
  parameter stays open until the reader is back at the call, and so does
  the default of a body it writes, since the caller may have called
  `w.WriteHeader(201)` first.
- A struct with the writer in a field is a builder, as in
  `New(w).WithStatus(404).Write()`. The reader follows the builder's
  fields along each path, so `Write` sends the status that path left in
  the field. When a method tests a field and the path settles the test,
  only the matching side is kept.
- A helper that writes its own parameter, as `if code == 0 { code = 500 }`
  does, is followed the same way, so a caller that passes 0 gets the 500
  and a caller that passes 404 gets the 404.
- So is a variable that a handler picks its status in, as in
  `code := 500; if missing { code = 404 }; http.Error(w, "no", code)`.
  The reader follows one that is passed to a call and is set to a status
  somewhere. It leaves the status unread when a pointer, a function
  literal or a loop can write the variable, or when it is one of several
  results of a call.
- A helper's paths become one branch per status, body and certainty. The
  branch keeps the conditions its paths share and joins the others with
  `or`, as in `r.Method == "" || r.Host == ""`. It gets an unmodeled
  condition instead when that would take more than six tests. A certain
  500 and a 500 in doubt stay two branches, because a single one would
  have to be in doubt and hide that the other path is certain.
- Two conditions with the same text are the same condition only when they
  come from the same place in the code. Two calls that each test
  `err != nil` test two different errors.
- Functions that call each other in a circle are read in rounds. A call
  back into the circle gets what the round before found, and the reading
  ends when a round finds what the one before did, after eight rounds at
  most. The call back says nothing about the inner call's own tests,
  since the same text there tests other values, so those branches get an
  unmodeled condition instead.
- Since a helper is read without its caller, one read serves every call
  that gives it the same things, and the run keeps it. The reader reads
  the helper again where the result could differ: at another depth when
  the limit cut it short, and when it is passed a function literal. A
  handler gets the same branches whichever handler was read before it.
  While a dependency ledger observes the database, a read serves only the
  handler that asked for it, because another handler's read wouldn't tell
  the ledger what this one depends on.
- Middleware responds on some paths and hands the request on when it calls
  the next handler. The reader knows the parameter that handler comes in
  from route discovery, and follows it like the writer: through another
  name, a helper, or a field of the struct the middleware returns. A
  path that calls it ends there as `delegate`. A status sent before the
  call is the one the route responds with, so that path is a response.
- Code suss can't read that gets the next handler without the writer
  can't respond, so it leaves nothing in doubt.
- A handler that middleware wraps, as in `auth(created)(w, r)`, isn't
  read as `created`, since `auth` decides whether `created` runs. The
  response is unread.
- A path that calls `w.WriteHeader(204)` and returns has sent a 204. For
  a library where setting a status doesn't send it, such a path gets a
  response only when the pack declares a return terminal.

#### When a status is in doubt

A status is certain only when suss followed everything that could have
changed it. A call or a use the reader doesn't recognize counts as one
that may send a response and may write every field of a builder it was
given. What that does depends on what happens next on the path:

- With no response after it, the path's response is unread, never a 200.
- A status sent after it comes out at low confidence with the reason,
  since the call may have sent another one first.
- A builder's field it could have written is left as the expression.

A step suss does recognize gets the same treatment when a path that
passes its statement may not have run it, or may run it later:

- on the right of `&&` or `||`, unless it calls a function suss reads
- in a goroutine
- in a loop, for the paths past the loop
- in code after a `break` or a `return`
- in a function with a `goto`, or with more paths than suss follows,
  unless the block always runs the step first, or the step is a call that
  either responds and ends the path or leaves the response alone

These are the cases a reader may not expect:

- A pack's function can be passed something that comes from the response,
  as in `http.Redirect(c.Writer, c.Request, "/new", 303)`. suss can't tell
  whether `c.Writer` is the response's own writer, so the 303 is in doubt,
  and so is a status sent after it.
- In `if r.Method == "GET" && cached(w) { return }`, the paths past the
  `if` are the ones where the method isn't GET and the ones where `cached`
  came back without a response. suss follows both, so a status sent after
  the `if` stays certain. The same goes for `||`, and for a name that is
  given the result first.
- A deferred call runs when the function leaves, in reverse order, with
  the arguments it had at the `defer`. It sends its status only when
  nothing was sent before.
- The status a recovering `defer` sends is certain only when nothing can
  panic after a response was sent, in the handler or in a helper. A
  handler that calls `audit.Log("created")` after `w.WriteHeader(201)`
  may panic there, and then the 500 is never sent.
- `controller.Flush()` can fail and send nothing, so a status after it is
  in doubt. `w.(http.Flusher).Flush()` can't fail, and sends a 200.
- `json.NewEncoder(w).Encode(v)` can also fail before it writes, and a
  handler may then send something else. The next section says what suss
  does with it.
- A 1xx status other than 101 isn't the response, so the next one is sent.
- A method called on one field of a builder, as `b.headers.Set("a", "b")`
  is, can have a pointer to that field and to nothing else of the
  builder's. The other fields stay as they were, unless the field was
  given the builder, as in `b.hooks = &hooks{of: b}`.
- Something with a pointer to a field can change it while a helper runs.
  That only matters when the helper stores a value in the field and then
  reads it back. Its responses are then in doubt.

A pack lists the library calls that take the writer and never send, such
as `http.MaxBytesReader`, under `neverSends`, and those don't put a
response in doubt. `http.NewResponseController` goes there with
`returnsResponse`, so a `Flush` on the controller is read as a flush of
the writer. A net/http pack also needs `http.SetCookie` there, the
controller's `SetReadDeadline` and `SetWriteDeadline`, and a pusher's
`Push`.

A library that gets a function literal can only run it. When the response
reaches a call only through literals, as in
`group.Do(id, func() (any, error) { return s.store.Load(c, id) })`, suss
reads their bodies, and the status stays certain if they leave the
response alone. It doesn't matter when the library runs them, or whether
it does. An error that a literal returns counts as sent, since the library
may give it back to the handler.

A router's response object is often a `context.Context` too, and
handlers pass it to their services. A function can't respond through a
parameter of that type unless it turns the context back into what it was.
What suss does with such a call depends on what it can see:

| The call goes to | What suss does |
|---|---|
| one function of the run | It reads the function. A type assertion there gives the response back, so what is sent through it is read. A type switch leaves the status in doubt. |
| an interface's method with several implementations in the run | It reads each one, and the status is in doubt unless all of them leave the context alone. |
| an interface's method with none, or a field or a local name of a function type | It goes by the parameter's declared type. A `context.Context` can't respond, and any other type may. When a method of the run with the same name turns its own context back, the status is in doubt. |
| a library's function | It doesn't know the parameter's type, so the status is in doubt. |
| a method of something declared as a `context.Context`, such as `ctx.Err()` | It can't respond. |

A result declared as a `context.Context` may be the one that was passed
in, so it counts as the response too. So does a literal's parameter, as in
`s.store.InTx(c, func(tx context.Context) error { … })`.

suss can give a certain status that is wrong in these cases:

- A method that suss didn't find turns the context back and responds. suss
  doesn't find out which types a service can be when it's a field of the
  handler's receiver, as in `s.store.Save(c)`, which is how most Go
  services are written. The same goes for a service that a project method
  gives back from a map, as in `one, ok := reg.Pick("a")`, and for one that
  a function gives back as an `any`. suss goes by the method's name then.
  That misses a method outside the run, and a method that passes its
  context to a function that turns it back.
- A function in a field or a variable turns the context back, as
  `s.save(c)` may. suss goes by the field's type, and doesn't look up which
  function is in it.
- A function passed by its name, as in `s.store.InTx(c, s.saveAll)`, turns
  the context back. suss doesn't read it the way it reads a literal.
- A literal turns the context back, and it is inside a struct or a list,
  as in `r.InTx(c, options{do: func(ctx context.Context) { … }})`. suss
  reads the literals that are arguments themselves. It also misses one
  whose parameter is an `any`, or an interface that embeds a context.
- The context is passed on inside another type, as in
  `s.store.Load(&session{Context: ctx, c: c})`.
- A service gives the context back as an `any` or in a field, and the
  handler responds with that.
- A router's context gives itself back from its own `Value` method, as
  gin's does for `gin.ContextKey`.
- The handler responds through its context's writer, as in
  `c.Writer.WriteHeader(400)`, or passes it to a function that does, and
  then calls `c.JSON(201, nil)`. A pack can't say yet which field or method
  of a context is its writer.

`randomHandlers.test.ts` checks all of this on made-up handlers. It works
out what each one sends for several inputs, and for encoders that fail. A
normal run makes about 200 of them. Run it with `SUSS_FUZZ_RUNS=200`, for
200 of each kind, after a change to the reader. The test fails when:

- suss gives a certain status that a run didn't send
- a run has no branch
- a statement that can't change a status, such as `b.headers.Set`, changes
  which runs get a certain one
- more than a few branches have conditions that rule each other out

#### When a helper says which path ran

```go
func ok(w http.ResponseWriter, r *http.Request) bool {
	if r.Host == "" {
		http.Error(w, "no host", 400)
		return false
	}
	return true
}

func save(w http.ResponseWriter, r *http.Request) {
	if !ok(w, r) {
		return
	}
	w.WriteHeader(204)
}
```

`save` returns early only after the path of `ok` that sent the 400, so it
has two responses, 400 and 204. Without this it would also list the 200
that net/http sends when a handler returns and hasn't sent anything.

suss leaves a path of the helper out when it returns one value and the
caller's test found the opposite one. That covers `true` and `false`, and
whether an error or a pointer is `nil`, for each of several results. The
helper can also return a named result, an error it tested, or what another
helper gave back. The caller can test the call itself or a variable.

A variable has the value of the last write before the test. Both paths stay
when suss isn't sure of a value:

| What makes it uncertain | Example |
|---|---|
| The last write is only on some of the paths | `if r.Method == "GET" { fine = false }` |
| Something else can write to the variable | `flip(&fine)`, or a write in a function literal |
| The function has a `goto`, or the write is in a loop around the test | |
| The helper returns a value that isn't written out there | `return r.Host != ""`, `return ErrNoHost` |
| A pointer that may be `nil` is returned as an `error` | `var p *problem; return p` |
| A deferred call recovers from a panic or writes the result | `defer func() { err = nil }()` |
| The test is a call in a `case` | `case !ok(w, r):` |

`randomResults.test.ts` makes handlers of this kind where every test in a
helper is about something else, so it can run each one with every
combination of them true or false. Half of them are middleware, whose
helpers call the next handler on some paths. The test fails when a run has
no response, and also when suss lists a response that no run sends.

#### When a response fails

```go
if err := json.NewEncoder(w).Encode(v); err != nil {
	http.Error(w, "no", 500)
}
```

An encoder that fails before it writes hasn't sent a status, so the 500 is
what the client gets. One that fails halfway has sent a 200 already. The
handler gets two branches: the 200 when `err` is nil, and the 500 in doubt
when it isn't.

| What the code does with the error | What suss does |
|---|---|
| tests it, and sends something or panics | It lists both, as above. |
| sends a status first, and then encodes | It lists that status, since a failure comes too late to change it. |
| returns it from a helper, as it is or wrapped by `fmt.Errorf` or `errors.Join` | The caller's test of the helper's error counts as the test. |
| logs it and goes on, or doesn't test it | It takes the error as one that never comes, so the 200 is the only response. |

This applies to every response a pack declares. `w.Write(b)` sends its
status even when it returns an error, and a pack has no way to say that
yet, so a 500 after a failed `Write` is in doubt though it's never sent.

suss doesn't see a failure that a helper reports some other way, such as a
`false`, or one that the handler returns for a framework to send.

#### What it reads from the request

`goRequestBodies(fn, reading)` lists the decodes whose input comes from
`Body` on the request, directly, through a helper, or through a binder
a pack lists, such as gin's `c.ShouldBindJSON(&req)`. A struct field
with no `json` tag is left out of the body's shape, since
`encoding/json` matches a key in any case and the checker compares
names exactly.

#### What the response reader leaves unread

- A method called through an interface with several implementations in
  the run, or none, unless all it gets of the response is a context.
- A builder that goes somewhere the reader doesn't follow: a map, a
  list, a channel, a package variable, or a pointer moved to another
  builder. A field a loop sets is left as the expression from the loop
  on.
- A status that something has a pointer to, as `&p.status` gives.
- A package variable, which any function of the run can change.
- A package constant written as `http.StatusForbidden`. The facts stop at
  a name from a package outside the run, so neither evaluator has a value
  for it. One written as `403` reads.
- A writer wrapped by a library, as `bufio.NewWriter(w)` does. A status
  sent on `w` after `gzip.NewWriter(w)` is in doubt, though the gzip
  writer only passes bytes on and never sets a status. A pack has no way
  to say that about a function yet. The most common case is a builder
  that takes its compressor from a `sync.Pool`.
- A writer wrapped by the project's own type, as in
  `http.Error(&recorder{ResponseWriter: w}, "no", 400)`.
- A status that middleware changes by passing on its own writer. When
  `teapot` below runs `next.ServeHTTP(&teapot{w}, r)`, a handler that
  sends 204 sends 418, and suss says 204:

  ```go
  func (t *teapot) WriteHeader(code int) { t.ResponseWriter.WriteHeader(418) }
  ```

- A function that gives back a handler, when the handler is called right
  there, as in `http.HandlerFunc(show)(w, r)`,
  `http.HandlerFunc(show).ServeHTTP(w, r)` or `auth(show)(w, r)`.
- A generic helper whose type is written out, as in
  `respond[User](w, 200, user)`. Without the type, `respond(w, 200, user)`
  reads.
- What a deferred function literal sends, as in
  `defer func() { w.WriteHeader(code) }()`. One that recovers from a
  panic and then calls `http.Error(w, "no", 500)` reads.
- A builder's name that can refer to one of several builders. Every use
  of it puts the statuses of all of them in doubt.
- A status taken from an error, as in `http.Error(w, "no", err.Status)`,
  or looked up in a map.
- A status set as a property and sent after the handler returns, as
  `c.Err = err; return`.

### What a pack can't read yet

- A pack can read the fields of `Route{Path: "/x"}` where the literal is
  written, and can't read them through a variable. In
  `var home = Route{Path: "/x"}` the rules follow `home` to the type
  `Route`, so `ValueOps.object` doesn't reach the literal. A map literal
  reads both ways.
- The facts state no `bodyCallAt`, so a callback's own statements, as
  in `routes(func() { get("/x") })`, are not a route table's entries.
  Entries made on a callback's parameter, as chi writes them, read.
- A receiver's `instanceOf` is the type's name, and the rules find a
  construction under the type spec the name binds. So a field a method
  reads, as `r.base` in `func (r *Resource)`, does not read under each
  struct literal that builds the type.

## Routes

`goRouteUnits(files, packs, db)` turns what each route table serves
into units. Each route is a handler unit on the function it runs, bound
to its method and path, with the middleware around it as wrapper
references and a middleware unit for each function that middleware
runs. A unit's branches start empty, and the response reader adds
them. `goUnitSummary(unit)` builds the summary once they are in.

A pack's route pattern says, beside its table:

| field | what it says | gin | chi | ServeMux |
|---|---|---|---|---|
| `pathSyntax` | how a path parameter is written | `colons` | `braces` | `serveMux` |
| `inputMapping` | which handler parameter is which part of the request | `c` is the context | `w`, `r` | `w`, `r` |
| `wrapperForm` | how middleware is written | `handler` | `takesNext` | `takesNext` |
| `handlerPasses` | calls that hand a handler on unchanged | | `http.HandlerFunc` | `http.HandlerFunc` |
| `servedThrough` | the method a value of a type serves a request through | | `ServeHTTP` | `ServeHTTP` |
| `stripsPrefix` | the call that takes a prefix off the path before its handler runs, with which argument is which | | `http.StripPrefix` | `http.StripPrefix` |
| `handlerType` | the library's own handler types, and what a handler function takes | `HandlerFunc`, taking a `Context` | net/http's, built in | net/http's, built in |
| `unread` | why a route has no path, in the library's words | Go's defaults | Go's defaults | Go's defaults |

### The function a route runs

The value a route is registered with comes to a function in one of
these ways:

- A function, a method value such as `s.list`, or a function literal
  is that function.
- A call that hands on its argument, `http.HandlerFunc(list)`, is read
  through to `list`.
- A call that passes one handler, `auth(list)`, is middleware around
  `list`. A call that passes none, `api.ListRepos(store)`, is a
  factory, and the function it returns is the handler. A call that
  passes more than one is read as a factory too.
- A value of a type whose `ServeHTTP` method is declared, as `&orders{}`
  is, runs that method.
- A router the project builds is a mount, which the next section covers.

Whether an argument is a handler comes from the type of the parameter it
fills. `showUser(loadUser)` is a factory because `showUser` takes a
`func(string) (User, error)`. A handler type is net/http's `Handler`,
`HandlerFunc` or `ServeMux`, one the pack declares, a function type that
takes what those take and returns nothing or an error, an interface with
`ServeHTTP`, or a project type or alias declared as any of these. A library's
function has no parameters to read, so there an argument counts when it
comes to a router or to a function that takes a request.

When the argument is a handler suss can't read, as in
`auth(promhttp.Handler())`, the route still lists `auth` and its handler
is left unread.

A name written more than once is read as what was written before the
read, so `h = auth(h)` followed by `h = logged(h)` is both, in a helper
that runs them on its own parameter too. A name that a branch may set to
something else has more than one handler, and the route is left unread
with the middleware every one of them has.

A handler kept in a parameter is read at each call that hands it over,
and one kept in a struct's field at each place that sets the field. The
facts settle both to the function `auth` returns, which passes over the
call to `auth` and loses the router inside it. `handedValues.ts` does
this from the calls and field writes in production code. A field is
read off the same value when the facts know it, and otherwise off every
value of the same struct type.

One read goes eight calls deep and looks at 5,000 values at most,
`READ_LIMIT`. What it hasn't reached by then counts as a handler suss
can't follow.

A route whose value comes to no function suss reads, such as a library's
`http.FileServer(dir)`, is a unit announced at its registration, with
its body marked as elsewhere, so it pairs and isn't read as a handler
that does nothing.

A declared function goes by its name, and a method by `Type.method`, so
two types' `ServeHTTP` in one file stay apart. A literal written at the
registration is labelled by the method it is registered with, and a
function a factory returns by the factory's name, as a label. A literal
written as middleware is numbered in the function around it,
`main.func1`, so two on one line stay apart.

A client unit on a method has the method alone as its name, `health`,
and the type in its path, `["Server", "health"]`, as a client does in the
other languages. `suss ask "what calls Server.health"` finds it by the
path, and a `.sussignore` rule matches the name.

### Routers no call builds

A route table starts from the call that builds a router. Go code can
have a ServeMux with no such call:

```go
var mux http.ServeMux
mux.HandleFunc("/items", list)

http.HandleFunc("/health", show)
http.ListenAndServe(":80", nil)
```

Before any table reads, `libraryRouters` states a call for each variable
declared with a type in the table's `kinds` and no value. Literals and
`new` already have one in the facts.

net/http's default ServeMux is a router no call in the program builds. A pack
declares it on its route pattern:

```ts
sharedRouter: {
  named: "DefaultServeMux",
  builtBy: "NewServeMux",
  registeredBy: { "net/http/pprof": ["/debug/pprof/"], expvar: ["/debug/vars"] },
}
```

suss states one call for it, at the first import of net/http, and every
read of `http.DefaultServeMux` is that call. The package's functions
with the same names as the table's roles, `http.Handle` and
`http.HandleFunc`, register on it.

Some packages register on it when they are imported, as `net/http/pprof`
does, and suss doesn't read their source. `registeredBy` gives the
patterns, and they are listed beside the routes wherever the default
ServeMux is served. A mount of it stays listed as well, since it serves
more than the routes suss read. A package the pack doesn't list isn't
seen registering anything.

Each program has a default ServeMux of its own, so two `main` packages in
one module don't share their routes. `programs.ts` follows the imports of
each `main` package to find the files it is built from, and a route in a
package both use is listed where each program serves it. A file with
`//go:build ignore` is a program by itself.

A program doesn't always serve its default ServeMux:

```go
func main() {
	http.HandleFunc("/health", show)
	mux := http.NewServeMux()
	mux.HandleFunc("/items", list)
	http.ListenAndServe(":80", mux)
}
```

Nothing serves `/health` here, so it has no path, and its reason points
at the `ListenAndServe`. A gin or chi server counts too. A pack lists
the methods of its router that start one, as `startsServer: ["Run"]`.

| What suss reads | What it says about the route |
|---|---|
| Every server of the program has a handler of its own | nothing serves it |
| The program puts another ServeMux in the variable later | nothing serves it |
| No program here is built with the package, and only this project can import it | nothing serves it |
| No program here is built with the package, and another project can import it | it has no path, since a program elsewhere may serve it |
| Suss can't follow a server's handler, or the handler may be nil | the path it is registered with |
| The project starts no server, as in a library | the path it is registered with |

A program that assigns `http.DefaultServeMux` has one ServeMux from
before the assignment and one from after. A server with a nil handler
reads the variable for every request, so it serves the last one. The
order is known inside one function, and between a package's variables,
`init` and `main`, which run in that order. Anywhere else the route has
no path, because suss can't tell which of the two it is on.

A server with no handler, or a nil one, serves the default ServeMux with
nothing around it. When another server has `auth(http.DefaultServeMux)`,
`bareServers` decides whether `auth` runs for every request. It is
listed as middleware suss can't be sure of when a server is bare, and
also when suss can't tell, as here:

```go
srv := &http.Server{}
if secure {
	srv.Handler = auth(http.DefaultServeMux)
}
```

### A router served through another

```go
api := http.NewServeMux()
api.HandleFunc("GET /items", list)
root := http.NewServeMux()
root.Handle("/api/", http.StripPrefix("/api", auth(api)))
http.ListenAndServe(":80", logged(root))
```

`list` is served at `GET /api/items`, behind `logged` and then `auth`.
A ServeMux passes the whole path on, so without the `StripPrefix` the
route would be `GET /items`, which `/api/` doesn't include, and the unit
would have no path and say why.

Each router is keyed by the call that builds it. The routes whose
handler comes to one are its mounts, and a route is built once for each
place its router is served, from the router out. A router mounted with
the prefix and without it serves both paths. The mount has no unit of
its own once a route is reached through it. It keeps one when the
handler may also be something else.

The outermost router has no mount. What is around it is read off the
handler the program passes to net/http, through `ListenAndServe`,
`ListenAndServeTLS`, `Serve`, `ServeTLS` or the `Handler` of an
`http.Server`, or of a struct that embeds one. When none of those
reaches the router, it is read off what the function that builds the
router returns. A router served twice at one path keeps the middleware
both servers run.

Sometimes suss can't follow a server's handler, as when a method of an
interface returns it. A router nothing else serves may be behind that
server, so its routes list the server as middleware suss can't read. A
loop that runs `h = auth(h)` is listed the same way, since it may add
`auth` any number of times. A handler a library makes, such as
`promhttp.Handler()`, isn't one of the project's routers and adds
nothing.

A router is often kept in a struct that is itself a handler:

```go
type API struct{ http.Handler }

func NewAPI() *API {
	a := &API{}
	a.Handler = a.routes()
	return a
}

root.Mount("/api", NewAPI())
```

suss reads through the struct to the router when one statement in the
program sets the field, so the routes `a.routes()` adds are under
`/api`. It does the same for a type whose `ServeHTTP` has
`a.router.ServeHTTP(w, r)` as its only statement. Such a method adds
nothing to the request, so it isn't listed as middleware. When two
statements set the field, the routes have no path, and whatever is
around the mount is one piece of middleware suss can't read.

A function can take a router and give back one of its own that mounts
it. What the call serves is then the router the function built:

```go
func withHealth(next http.Handler) http.Handler {
	r := chi.NewRouter()
	r.Get("/health", ok)
	r.Mount("/", next)
	return r
}

root.Mount("/x", withHealth(users))
root.Mount("/y", withHealth(orders))
```

`/health` is served under `/x` and `/y`. The routes in `users` and
`orders` have no path when two calls pass different routers, because
suss reads `withHealth` once and can't say which copy has which. The
same goes for a router that comes through a struct, as
`from(deps{h: users})` or `keep(users).h` does, when several calls fill
the field. A function that returns its parameter, or wraps it in
middleware, gives each call the router that call passed.

When a prefix doesn't read, a route that has another path keeps that
one, and the mount goes on the list of what serves beside the routes. A
route with no other path has none.

A route has no path in three more cases, each with its own reason:

- The mount takes a method the route doesn't, as `GET /api/` does for a
  `POST` route.
- The router is registered on net/http's `DefaultServeMux`, with
  `http.Handle("/api/", api)`, and no pack declares that router with
  `sharedRouter`. One registered at `/` keeps its routes' paths, since
  `/` serves every path as it is.
- The routers above it mount one another and nothing serves any of them.

Two routers that mount one another, with a server on one, are each
served through the other once. A request that comes back to a router it
already went through runs the same routes, so those longer paths aren't
listed, and the mount that leads back is listed as serving everything
under its path.

A router has at most 64 places, `PLACE_LIMIT`. One mounted twice at each
of twelve levels would have 4,096, each with a copy of every route. The
mounts past the limit are listed beside the routes as serving any path.

### Paths

| syntax | one segment | the rest of the path | other |
|---|---|---|---|
| `colons` | `:id`, up to the next slash | `*path`, read as `{path*}` | |
| `braces` | `{id}`, `{id:[0-9]+}` | a bare `*` | |
| `serveMux` | `{id}` | `{path...}`, read as `{path*}` | `{$}` ends the path; a path ending in `/` serves everything under it, read as `/*` |

A path that starts with a hole starts with the base the deployment
serves the app under, as the table's `deploymentBase` writes it. The
base is kept as written and the parameters are read after it, so
`{RootPath}/repos/{owner}` keeps `{RootPath}`.

`pathReads.ts` reads a helper's path once for each caller, through `+`
and `path.Join`. These two calls give `{BasePath}/api` and
`{BasePath}/web`:

```go
func mount(r chi.Router, p string, h http.Handler) {
    r.Mount(path.Join(cfg.BasePath, p), h)
}

mount(r, "/api", api())
mount(r, "/web", web())
```

A base has to be one value that didn't read, at the front of the whole
path. A path with two of them has no path, and so does one under
another prefix. A value that depends on what the caller passed, such as
`strings.ToLower(p)`, isn't a base either. A field is one only when a
single statement in the program sets it. Setting an empty one to a
default, as in `if cfg.Base == "" { cfg.Base = "/api" }`, doesn't count.

A ServeMux pattern may start with a host, `api.example.com/items`. The
host is left out of the path and isn't put on the binding, because the
checker would then turn down every client that writes a relative URL.

A route whose path did not read is a unit with no path that says why,
in the pack's `unread` words or Go's defaults.

### Middleware

Middleware runs outermost first: each scope's, each `Use` before the
route on the same router, the route's own handlers before the last, and
then the calls written around the handler value. A `Use` inside a
project function runs where the function is called, so it covers the
caller's routes after the call and none before it.

- In the `handler` form, as gin writes it, the middleware is a handler,
  and its unit is the function it comes to, a factory's returned
  function included.
- In the `takesNext` form, as net/http and chi write it, the middleware
  is handed the next handler and returns one. Its unit is the handler
  it returns, named after the function that returns it. The unit also
  says which function is handed the next handler, and in which
  parameter. The response reader uses that and nothing else to read
  `next.ServeHTTP(w, r)` as handing the request on.

Middleware in the `handler` form passes the request on by returning when
the pack lists the methods that stop the chain under `stopsChain`, as
gin's `Abort`:

    func auth(c *gin.Context) {
        if c.GetHeader("X-Key") == "" {
            c.Status(401)
            c.Abort()
            return
        }
    }

The first path sends 401 and the other hands the request on. A path that
may have called `Abort`, or that gave `c` to code suss didn't read, is
both. Without `stopsChain` such a return is read as in any handler. The
reader doesn't know `c.Next()`, so `c.Next(); c.Abort()` is read as
stopping the chain, though the next handler has already run by then.

Middleware suss can't read is a reference to no unit, placed where it
is written: a library's own, such as `gin.Recovery()`, one that returns
more than one handler, and a slice spread into `Use(mws...)` or a route.
A slice written in full, in place or behind a local name nothing writes
again, is read as the arguments it writes. One `append` adds to, one a
function returns, a variadic parameter and a package's variable are not,
since part of a slice could give the wrong handler. The
checker reads such a reference as middleware that may send any status
from 300 up, and lowers its confidence in a finding about one. A spread
list is listed after the middleware that did read, wherever it runs in
the chain, because the route table keeps it apart from the rest.

### What a library serves beside its routes

Each pack's statement lists what may serve a call no route matches:

- a mount the table could not follow serves every path under where it
  is mounted, or any path when that did not read;
- a pack's `fallbacks`, such as gin's `NoRoute`, serve any path. The
  call has to be on a router, or on a receiver suss can't place, so
  `http.NotFound(w, r)` and a project type's own method aren't listed;
- a pack's `statics`, such as gin's `Static`, serve GET and HEAD under
  their prefix when called on a root, and any path when called on a
  group, since the scan doesn't see the group's prefix.

All three are served wherever the router they are on is served, as its
routes are. A `NoRoute` on a router mounted under `/api` serves any path
under `/api`, and a `Static("/files", dir)` there serves `/api/files`. A
router the table can't place leaves its entry serving any path.

Calls in test code are left out.

### Test code

A route registered in test code, or whose handler is written there, is
test code, and so is middleware only such a route runs. When a test hands
its own router to a production function, the routes that function adds
aren't listed at the test's path, because the program doesn't serve them
there. The summary of a test route has `location.inTests` set. Test code
is what the rules under "Which files are test code" say.

A `Use` in a test covers the routes that test serves and none the
program does. In production code, Go runs a package's variables, then
`init`, then `main`, so a `Use` in `init` covers what `main` registers. A
function nothing calls is read after those and covers nothing of theirs.

A router built in a function nothing calls is still read as served, in
Go and in every other language, since the route table finds routers by
the call that builds them and doesn't ask who runs it. So is a router
the program builds and then drops, as `h := newA(); h = newB()` drops
the first one.

### A value that changes after it is written

```go
func add(g *gin.RouterGroup) {
    if os.Getenv("V2") != "" {
        g = g.Group("/v2")
    }
    g.GET("/items", list)
}
```

The facts read `g` as the group the caller passed. `whenUsed.ts` says
whether something may have changed a value between where it was written
and where a route uses it, and paths, routers, handlers, middleware,
struct fields and lists all ask it. Where the order of the statements
settles the value, the route uses that. Otherwise:

| What changed | What suss lists |
|---|---|
| a path | the route with no path |
| the router a route is on | the route with no path |
| a handler | the route with no function |
| middleware | the route with that piece unread |
| a mounted router | the routes of each router it may be |
| a struct's field that a path starts with | the route with no path, also when the field is read off a call, `conf().Base`, or an element, `all[0].Base` |
| a struct's field that a caller passes as a string | that caller's route with no path |
| a struct's field with a router in it, or a package's variable set from itself, `api = api.Group("/v1")` | the route with no path |
| a struct's field with a handler or middleware in it | as for a handler or middleware above |
| an element of a list, `paths[0] = "/a"` | one route for the loop, with no path |

It doesn't matter whether a statement, a method, an option function or
another package sets the field. One that is only trimmed, as in
`cfg.Base = "/" + strings.Trim(cfg.Base, "/")`, is the same base.

A base that comes from one environment variable is labelled with it, so
`os.Getenv("BASE_PATH")` gives `{BASE_PATH}/items`, through names,
fields, parameters and project functions. When a branch picks between
two variables the base gets neither name.

`paths = append(paths, "/b")` adds a route for `/b`, in a branch or not.
A name that is set again after a nested function reads it may have
either value when the function runs, so it is never settled.

suss doesn't tell two values of one struct type apart. When two
constructors set the same field, every value of the type may have either.

A route that has no path because of any of this says why, with the file
and line where suss lost the value.

### A router kept in a field

```go
func (s *Server) init() {
	r := chi.NewRouter()
	r.Route("/api", func(r chi.Router) {
		r.Use(auth)
		s.router = r
	})
}
func (s *Server) routes() { s.router.Get("/items", list) } // GET /api/items, behind auth
```

A route on `s.router` belongs to the router the field was set to, in
whichever method that was. When a callback set it, the route is read
where the callback is handed, with that call's path and middleware. When
the field may be one of two routers, the route has no path.

```go
func (s *Server) Add(at string, h http.HandlerFunc) { s.router.Get(at, h) }

s.Add("/a", list) // GET /a, handled by list
s.Add("/b", show) // GET /b, handled by show
```

`Add` is read once for each call to it, with what that call passes. The
same goes for a function that registers on a router in a package's
variable, and for a method that calls `Add` with its own caller's path.
`callerReads.ts` decides which functions those are.

The route has no path in these cases:

- Nothing outside a test calls the function where suss can see it.
- The function returns the group it makes, as `return
  s.router.Group(at)` does, and callers pass different paths. suss would
  otherwise list every caller's routes under every caller's path.
- The path goes through a field before it is registered, as in
  `opts.path = at`.

### Several routers from one piece of code

```go
func New() *Server { return &Server{router: chi.NewRouter()} }

a, b := New(), New()
a.routes()                 // registers /items
root.Mount("/a", a.router) // GET /a/items
root.Mount("/b", b.router) // nothing
```

The facts have one `chi.NewRouter()` for both servers. The route table
tells the two apart by the call that builds each server and the calls
that led there, which `constructions.ts` in `@suss/recognize` reads. A
route goes under a mount only when both belong to the same server. The
same works for a function that returns the router itself, for a method
such as `init` that sets the field, and for `s.Add("/items", list)`.

A group whose path is its function's parameter is another group at each
call, even on one router:

```go
func under(e *gin.Engine, v string) *gin.RouterGroup { return e.Group("/" + v) }

a, b := under(e, "v1"), under(e, "v2")
a.GET("/a", list) // GET /v1/a
b.GET("/b", list) // GET /v2/b
```

`under(e, "v1").GET("/a", list)`, with no variable for the group, has no
path, and neither does a route on a group kept in a field or made by a
method.

A route has no path when the source doesn't say which server it is on:

- One struct literal is written for each server, and a method registers
  the route.
- `New(r)` is called with two routers.
- `a` is given another server later, or `init` runs twice on one server.
- The router is in a field of a field, or the calls are in a loop.
- A ServeMux is mounted through `http.StripPrefix` or middleware. suss
  finds those mounts after the route table is read.

When only one struct literal in the program sets a field and nothing
assigns it, `builtWith` in `whenUsed.ts` reads the field as what that
literal gives it, in every method.

A call that gives back what it is passed is read with that call's own
arguments, as `keep(b).R` and `from(deps{h: a})` are. `throughCalls.ts`
does that.

### Routes only some callers get

```go
func resource(r chi.Router, path string, writable bool) {
    r.Get(path, list)
    if writable {
        r.Post(path, create)
    }
}

resource(r, "/tags", false)  // GET /tags
resource(r, "/albums", true) // GET /albums, POST /albums
```

A route is left out for a caller when a condition on the way to it can
only go the other way, and so is a `Use`. `@suss/recognize` decides that
for each way to a route, and `callerConditions.ts` tells it which
conditions there are and what each call passes. That works for:

- `if`, `else`, a `switch` on a value or without one, and an `if` before
  the route that returns;
- what a function passes on to a second one;
- a field of a struct, a `nil` handler, a package's constant, and a field
  of the value a method is called on;
- a function that builds a router, as in
  `r.Mount("/tags", resource(false))`.

The conditions go through `soundValueOf`, since a wrong value here would
lose a route. The route stays when the condition may still go both ways,
when the function sets the parameter or takes its address, and when the
function may call itself, also through others. The walk only follows the
first turns of such functions, and `if n == 0` may come true on a later
one. A route under `if debug` is left out everywhere when `debug` is a
constant that is false. A `Use` whose condition is true for a caller
still counts as one that may not run on that caller's routes.

### A router suss loses track of

```go
func (s *server) secure() { s.r.Use(auth) }
func (s *server) routes() { s.r.GET("/items", list) }

public := &server{r: gin.New()}
admin := &server{r: gin.New()}
```

suss can't tell which router `s.r` is here. Wherever it loses a router,
what is registered there puts other routes in doubt, and none of it is
dropped:

- A route is listed with its method and handler. It has no path, and the
  reason gives the part suss did read, `/items`.
- A `Use` is unread middleware on the routes of every router it may have
  been called on.
- A router mounted there has no path for its routes, and neither does
  any router that may be the one in a mount suss can't read. The reason
  gives that mount when there is one.

A mount can have one router suss follows and one it loses, when a
helper's callers pass both or a name is set to either. `valuesLost.ts`
goes back through every value the mount's handler may be, so the lost
one still has its doubt.

`routerFlow.ts` decides which routers those are. A router may be one
suss lost when its type fits and the program puts it in a field, a
package's variable or a struct, or passes it to a call suss doesn't
follow. A router that never leaves the function that builds it isn't in
doubt. A type that can't be the router's, such as another library's,
rules it out as well.

A `Use` that only some ways to a route run is on that route with
`mayNotRun`, so the route lists what the middleware sends at low
confidence. Here `GET /items` lists the 302 and gives
``only some ways to this route call g.Use(...)`` as the reason:

```go
if os.Getenv("HTTPS_ONLY") != "" {
	g.Use(redirectToHTTPS)
}
g.GET("/items", listItems)
```

That covers one in an `if`, one after an early return, and middleware
that runs on only one of two ways to the same route. The route lists it
where it runs, so before the middleware that a later `Use` adds. A `Use`
in a function that suss can't see every caller of is still unread
middleware, because the route table doesn't read what that call
registers. A `Use` in the other arm of the route's `if` isn't on the
route at all. `defer secure(r)` runs when its function returns, so it
covers what the caller registers next.

A path built from a name with several values, as in a loop over
`[]string{"v1", "v2"}`, gives a route for each value, up to 64. When one
of the values doesn't read, the route has no path.

### What route discovery leaves out

These give a wrong route or leave one out:

- suss doesn't compare one condition with another, so a branch that can't
  be taken after the one around it still counts. Here it lists `/b/items` as
  well as `/a/items`:

  ```go
  if os.Getenv("A") != "" {
      g := r.Group("/a")
      if os.Getenv("A") == "" {
          g = r.Group("/b")
      }
      g.GET("/items", list)
  }
  ```

  A condition on a loop's own variable isn't compared either, so suss
  lists `/v1/b` here as well as `/v2/b`. `if v == "v1" { continue }`
  before the route does the same:

  ```go
  for _, v := range []string{"v1", "v2"} {
      g := r.Group("/" + v)
      if v == "v2" {
          g.GET("/b", list)
      }
  }
  ```

- A `Use` after a route in the same loop covers the route on the next
  time round, and suss lists it on neither:

  ```go
  for _, p := range []string{"/a", "/b"} {
      r.GET(p, list)
      r.Use(auth)
  }
  ```

- A router's method called through a variable isn't read, so a `Use` is
  missing from the routes here, and a `GET` would be missing itself:

  ```go
  use := r.Use
  use(auth)
  r.GET("/items", list)
  ```

- A slice of handlers that a function changes is read as it was written.
  After `swap(hs)` runs `hs[0] = show`, `r.GET("/a", hs...)` still gives
  the first handler.
- The same condition in two functions isn't compared either. `main` only
  calls `mount` with `V2` set, so `users` is never served, and suss lists
  its routes under `/api` as well as the ones in `orders`:

  ```go
  func mount(r chi.Router, h http.Handler) {
      if os.Getenv("V2") != "" {
          h = orders
      }
      r.Mount("/api", h)
  }

  if os.Getenv("V2") != "" {
      mount(r, users)
  }
  ```

- What a function gives back isn't read for each call. `with` gives back
  the router it was passed or a new one, so once `reg` runs for two
  routers, suss mounts each of them on the other as well. For a router
  under `/b` it lists `/b/m/m/items`, which nothing serves, and leaves
  out `/b/items` without a word:

  ```go
  func with(o Options) chi.Router {
      r := o.Router
      if r == nil {
          r = chi.NewRouter()
      }
      r.Get("/items", list)
      return r
  }

  func reg(r chi.Router) {
      with(Options{Router: r})
      r.Mount("/m", with(Options{}))
  }

  reg(a)
  reg(b)
  ```

- An unread value the path starts with is read as a base with a slash
  after it. `r.Get(os.Getenv("BASE")+"-items", list)` gives
  `{BASE}/-items`, and `"/" + tenant + "/x"` gives a base and `/x`.
- A package's variable that something changes through its address keeps
  the value it was written with. This gives `/a/x`:

  ```go
  var base = "/a"

  flag.StringVar(&base, "base", base, "where the app is served")
  r.Get(base+"/x", list)
  ```

- A struct copied before its field is set again is read as if it were
  set too. This gives `/b/x`:

  ```go
  old := *cfg
  cfg.Base = "/b"
  r.Get(old.Base+"/x", list)
  ```

- A router wrapped in a function that takes the router's own type gives
  its routes no path. The function may change the path before the router
  sees it, as this one does:

  ```go
  func lower(api chi.Router) http.Handler {
      return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
          r.URL.Path = strings.ToLower(r.URL.Path)
          api.ServeHTTP(w, r)
      })
  }

  root.Mount("/v1", lower(api))
  ```

- A mounted ServeMux with no routes is listed as a mount, at `* /v1/*`,
  when the handler mounted forwards to it. The app returns 404 for every
  path there:

  ```go
  func empty() http.Handler {
      mux := http.NewServeMux()
      return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
          mux.ServeHTTP(w, r)
      })
  }

  root.Handle("/v1/", http.StripPrefix("/v1", empty()))
  ```

- A function that takes its router in an options struct gives its routes
  no path when several calls pass it different routers and it checks for
  nil, or different bases. With one call, both are read. This gives
  `/v1/items` and `/api/items` no path:

  ```go
  func With(o Options) {
      r := o.Router
      if r == nil {
          r = chi.NewRouter()
      }
      r.Get(o.Base+"/items", list)
  }

  With(Options{Router: root, Base: "/v1"})
  With(Options{Router: api, Base: ""})
  root.Mount("/api", api)
  ```

  One call in a function that runs for two routers also gives no path
  when another function that runs calls `With` too. A variable that calls
  the function, as `add := With` does, counts as a call suss can't read.

- A router that comes from `sync.OnceValue` loses its routes, and nothing
  says so. suss lists a registration it can't place only when it knows
  that the receiver is a router, and here that takes the result type of a
  generic call:

  ```go
  var get = sync.OnceValue(func() chi.Router { return chi.NewRouter() })

  r := get()
  r.Get("/items", list)
  ```

- A deferred function that sets a named result after the `return` is
  passed over. This gives `/api/users`, and the routes of `page` are
  listed as though nothing mounted them:

  ```go
  func pick() (h http.Handler) {
      defer func() { h = page() }()
      return users()
  }

  r.Mount("/api", pick())
  ```

- A list that a function changes before it returns it is read as the
  function first wrote it. This gives `/a`, and an appended path would be
  missing:

  ```go
  func paths() []string {
      all := []string{"/a"}
      all[0] = "/b"
      return all
  }

  for _, p := range paths() {
      r.Get(p, list)
  }
  ```

- So is a list with an element set through its address or through a
  slice of it, as `first := &paths[0]; *first = "/b"` or
  `rest := paths[1:]; rest[0] = "/b"` does.
- A base in front of a path parameter in one expression has no path, and
  neither has a base in a ServeMux pattern. Both say so:

  ```go
  r.Get(os.Getenv("BASE")+"/{id}", list)
  mux.HandleFunc("GET "+os.Getenv("BASE")+"/x", list)
  ```

- A field that a branch sets to one router or another gives both routers'
  routes no path:

  ```go
  if os.Getenv("LITE") != "" {
      a.api = newLite()
  } else {
      a.api = newFull()
  }
  r.Mount("/b", a.api)
  ```

- A constructor that takes a router and keeps it in a struct reads as
  middleware. Here `NewAPI` is listed on the routes in `users`:

  ```go
  func NewAPI(h http.Handler) *API { return &API{h: h} }

  r.Mount("/a", NewAPI(users))
  ```

- With a table whose `joins` is `merged`, two slashes in a path the
  source writes become one. chi serves this at `/a//x`, and suss lists
  `/a/x`:

  ```go
  func add(r chi.Router, p string) { r.Get(p+"/x", list) }

  add(r, "/a/")
  ```

- A route registered through a variable set to net/http's own function is
  missing:

  ```go
  handle := http.HandleFunc
  handle("/items", list)
  ```

- A file that brings net/http in with a dot import has no routes on the
  default ServeMux:

  ```go
  import . "net/http"

  func main() { HandleFunc("/items", list) }
  ```

- What an imported package registers on the default ServeMux is missing
  when the pack's `registeredBy` doesn't list that package:

  ```go
  import _ "example.com/metrics"

  func main() { http.ListenAndServe(":80", nil) }
  ```

- A program counts as having a package's routes when it imports the
  package, even if it never calls the function that registers them. A
  server in a function nothing calls counts as started.
- The routes an import registers have no prefix when the program puts no
  routes of its own on the default ServeMux and mounts it with a table
  suss doesn't read. They are listed with the path the package gives them.
- A pack is skipped when no file in the project imports its library. So
  routes on a chi router are missing when another library builds it and
  the project never imports chi itself:

  ```go
  r := platform.NewRouter()
  r.Get("/items", list)
  ```

These are listed with something unread:

- A handler reached through an interface is not followed until the
  adapter states which implementation each interface has.
- A loop over a list parameter, `for _, p := range paths`, gives one route
  with no path for each call when the callers pass different lists.
- A static directory under a group is read as serving any path.
- A function or method that does something of its own before it calls
  `router.ServeHTTP(w, r)` is listed as the handler where it is
  registered. The router's routes have no path, since the function may
  have changed the request.
- A loop over option functions, `for _, o := range opts { o(r) }`, puts
  unread middleware on the routes when one of the functions calls `Use`.
- Routes on `s.r`, as at the start of the previous section, have no path.
- A route has no path when the function that builds its router is called
  more than once and the route is registered outside it. Here `list` has
  no path, and anything `build` registers itself is listed under both.
  The same goes for a route after a loop that builds the router:

  ```go
  func build() chi.Router { return chi.NewRouter() }

  a, b := build(), build()
  a.Get("/items", list)
  r.Mount("/a", a)
  r.Mount("/b", b)
  ```

Two layouts are slow to read: 128 groups nested in one another, and a
chain of 256 helpers that each hand the router to the next.

`randomRoutes.test.ts` runs random programs through an interpreter and
compares the routes. The interpreter's gin, chi and ServeMux were
written from what those libraries document.

## Reading a project into summaries

`extractGoProject` runs the readers above over a whole project:

1. It parses every file and states the facts for all of them. Which
   types implement each interface comes right after, before anything asks
   the first question, because an answer given earlier could miss a type.
2. It finds the routes with their middleware, what each one sends, and
   the functions that send requests.
3. It follows the calls from those and from startup code, which is
   `main`, every `init` and the values of package variables. Every
   function it gets to has a summary.
4. It adds what each piece of middleware sends to the routes it runs
   around, and links each call to the summary of the function it runs.

What this leaves out:

- A function that no route, request or startup code leads to has no
  summary.
- `withoutTestFiles` takes the test files out of the list, so they are
  never parsed. A run without them can't say that a test calls a
  function. The adapter reads whatever list it is given, so a pack for a
  testing library can still get those files.
- After any edit, a run reads the whole project again. The extraction
  cache only has the result of the whole run, which comes back when
  nothing has changed.

## Using the parts yourself

`extractGoProject` is built from functions this package also exports. The
examples below build on each other.

To follow names, read every file and state the facts into a database
that `@suss/resolution` asks questions of:

```ts
import { Database } from "@suss/datalog";
import { askResolution } from "@suss/resolution";

import {
  discoverGoProject,
  emitGoFacts,
  readGoFiles,
} from "@suss/adapter-go";

const project = discoverGoProject("/path/to/app");
const read = await readGoFiles(project);
// read.unread lists each file that could not be read or parsed, with the reason
const db = new Database();
const facts = emitGoFacts(db, project, read);
askResolution(db, ["/path/to/app/web/web.go:310-325"]);
db.lookup("wantedResolves", 0, "/path/to/app/web/web.go:310-325");
// the `Find` method `s.repo.Find` calls, found through the field's declared type
```

To read what an expression comes to, bind the evaluator to the same
database and pass it a node:

```ts
import { bindGoEvaluator, evaluatedValue, soundValueOf } from "@suss/adapter-go";

bindGoEvaluator(db, { files: read.files, facts });
evaluatedValue(pathArgument, db);
// a string, a template such as "/api/v1/users/{id}", a status number, or a hole
soundValueOf(errArgument, db);
// every value it can have in any run, or a hole when the reader can't see every run
```

To run a pack, bind the project once, then hand the pack runner the
files and the pack:

```ts
import { relative } from "node:path";

import {
  bindGoProject,
  goDeclaredEffectsAt,
  goReadSites,
  goRequestsAt,
  goRouteSets,
} from "@suss/adapter-go";

bindGoProject(db, { files: read.files, facts });
const files = read.files.map((parsed) => ({
  parsed,
  displayPath: relative("/path/to/app", parsed.path),
}));
goRouteSets(files, [pack], db);
// each route table the pack declares, composed over every file
goRequestsAt(call, file.path, [pack], db);
// the method, path and host of each request the pack reads at a call
goReadSites(fn).flatMap((site) => goDeclaredEffectsAt(site, file.path, [pack], db));
// the storage, SQL and message effects the pack records in a function
```

`bindGoProject` also binds the evaluator, so a pack's URL, path or SQL
text reads through the same values as `evaluatedValue`. The fact source
it builds, `factSourceOf(db)`, is what `@suss/recognize/ops` reads.
[What a pack reads](#what-a-pack-reads) lists its members.

To turn a pack's route tables into units, hand the same files to
`goRouteUnits`:

```ts
import { goRouteUnits, goUnitSummary } from "@suss/adapter-go";

const { routes, wrappers, servedBeside } = goRouteUnits(files, [pack], db);
// a handler unit for each route, bound to its method and path, with the
// middleware it runs as wrappers; a unit for each middleware function;
// and what each pack serves beside its routes
goUnitSummary(routes[0]);
// the summary, marked as test code when the route is registered in test code
```
