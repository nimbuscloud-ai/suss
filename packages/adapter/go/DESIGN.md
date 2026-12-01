# Go adapter design

The rules this package follows when it lays out a Go project: which
files it reads, which of them are test code, and where an import's code
is. The [README](./README.md) says what the package is for.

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
