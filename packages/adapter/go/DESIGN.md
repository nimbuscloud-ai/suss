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
`evaluatedValue` and not by `soundValueOf`.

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
| `keysSupplied`, `globalsReaching`, `handedReaching` | These follow a helper such as `getEnv(key, fallback)` to the keys its callers pass, and follow the output streams. Go doesn't state them yet, so an environment read inside such a helper has no variable name. |
| `positionalCount` | Go has no keyword arguments, so every argument is positional and the ops' own count is right. |
| `runtimePathOf` | The ops' default reads the path off `importedFrom` and the member reads, which `spellsGlobal` already spells. |
| `classNameOf`, `classKeyOf`, `classBodyCalls` | Go has no class body. A struct's methods are written outside it. |
| `dropped`, `returnedItemsOf` | Left unset, a router a function builds is never dropped and a call's returned collection says nothing. None of the Go packs planned so far reads either. |

`decodedInto` says what a decode fills, as
`json.NewDecoder(r.Body).Decode(&req)` fills `req`. A handler's
request body and a client's response body are both read through it.

### The pack runner

`pack.ts` runs a pack's declarations over Go's facts, the way the
Python adapter's declared discovery does:

- `goModuleOps(file, db)` is the module a pattern reads. Its exports
  are the package-level names the file declares, and its body calls are
  the calls outside every function, as in a package variable's value.
- `goRouteSets(files, packs, db)` composes each declared route table
  over every file. What a call in a test file says about a router that
  production makes is left out.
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

- A struct literal states `holdsProperty` for each field but no
  `writtenEntryAt`, so `ValueOps.property` and a route table of objects
  read nothing off `Route{Path: "/x"}`. A map literal reads.
- The facts state no `bodyCallAt`, so a callback's own statements, as
  in `routes(func() { get("/x") })`, are not a route table's entries.
  Entries made on a callback's parameter, as chi writes them, read.
- A receiver's `instanceOf` is the type's name, and the rules find a
  construction under the type spec the name binds. So a field a method
  reads, as `r.base` in `func (r *Resource)`, does not read under each
  struct literal that builds the type.
- A call through a package's import, `alerts.Notify(deliver)`, does not
  fill `Notify`'s parameter, since `callsFunction` has no rule for a
  member read off a package. A call in the same package fills it.
- The evaluator doesn't know net/http's method constants, so a pack
  can't read a request's method when the code writes `http.MethodGet`.
  A method written as `"GET"` reads.
- A Go 1.22 pattern puts the method inside the path string, as in
  `mux.HandleFunc("GET /orders", list)`. A route table reads the string
  whole, so a net/http pack has to split the method off.
- A route table starts from a value the entries are made on.
  `http.HandleFunc("/orders", list)` registers on net/http's own mux,
  which the source never writes as a value, so a route table can't
  read it.
