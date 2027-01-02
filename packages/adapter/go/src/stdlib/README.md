# stdlib/

The parts of Go's standard library the adapter reads without a pack. So far that is the environment: `os.Getenv` and `os.LookupEnv` are config reads, and the defaulted rule in `defaulted.ts`, one folder up, says what the program does when a variable is missing.

```go
func load() (*Config, error) {
	base := os.Getenv("ORDERS_URL") // ORDERS_URL, defaulted, default "http://localhost:8080"
	if base == "" {
		base = "http://localhost:8080"
	}
	dsn := os.Getenv("DATABASE_URL") // DATABASE_URL, required
	if dsn == "" {
		return nil, errors.New("DATABASE_URL is required")
	}
	return &Config{base, dsn}, nil
}
```

```ts
goEnvironmentReads(fn, file, db);
// [{ effect, at }]: a config-read effect for each read, and the call it was read at
copingAt(read, { names, source });
// { coping: "required" | "defaulted" | "unsettled", fallback }
```

A config read is `defaulted: true` when the rule says defaulted, and records the fallback when the evaluator settles it to one string, number or boolean. A required or unsettled read is `defaulted: false`, as a read with no test is in the other languages.

## Files

| File | What it does |
|---|---|
| `environment.ts` | The environment as a read chain, declared with `runtimeReads` the way Python's and Ruby's are |
| `environmentRead.ts` | Asks the chain what one call reads, so the rule finds other reads of the same variable |
| `dispatch.ts` | Runs the chain at every call of a body through the pack runner |

## What the chain reads

| Go | Read |
|---|---|
| `os.Getenv("X")`, `os.LookupEnv("X")` | a config read of `X`, whose callee is the call as written |
| the same through `import sys "os"` | the same, since the call is matched by the import path |
| `os.Getenv(name)` | a config read with no name, since the program works the key out |
| a project function called `Getenv` | nothing |

## Required, defaulted and unsettled

Go returns errors where Python raises them, so the rule asks whether a missing value ends in a failing exit. The exits come from `goBodyPaths`: a `return` whose last value is a non-nil error, `panic`, and `log.Fatal`, `log.Fatalf`, `log.Fatalln` and `os.Exit`.

| The code | The read is |
|---|---|
| a missing value always ends in a failing exit | required |
| a missing value gets past the test without one | defaulted |
| the arm a missing value takes writes the name again, `if port == "" { port = "8080" }` | defaulted, with `"8080"` as the fallback |
| `cmp.Or(os.Getenv("X"), "d")` | defaulted, with the next argument as the fallback |
| a missing value gets past the test, and then for sure to a place that uses the value | required |
| every use is a test whose value is kept, `return os.Getenv("X") != ""` | defaulted |
| no test of the read | unsettled |
| a missing value ends in an exit the path reader can't settle, such as `return errUnset` | unsettled |

A missing variable reads as `""`, and the flag `v, ok := os.LookupEnv("X")` assigns as `false`. A test is read when it compares the read, a name it was assigned to, or another read of the same variable with a value the evaluator settles:

| Test | A missing value |
|---|---|
| `v == ""`, `"" == v`, `len(v) == 0` | takes the true arm |
| `v != ""`, `len(v) > 0` | takes the false arm |
| `v == "prod"`, any value that isn't empty | takes the false arm |
| `strings.ToLower(v) == "prod"`, `strings.EqualFold(v, "prod")` | takes the false arm |
| `ok`, `!ok` | takes the false arm, the true arm |
| `on`, after `on := v == "prod"` | goes the way that test does |
| `!a`, `a && b`, `a \|\| b` | follows the side that decides; `v == "" && strict` decides nothing |
| `switch v { case "": .. }` | takes the empty case |

Three choices decide the hard cases:

- **The first test on each path decides it.** After `if v == "" { v = "d" }`, a later `if v == "x"` tests the default, not the missing value. A test of a name before the read assigns it tests an earlier value, as `if path != ""` does before `path = os.Getenv("X")`. Until the program writes the name again, a later test on the path has to agree with the first: after `if v == "x" { return nil }`, a path through `if v == ""` to an error is the one a missing value takes, and the path past both tests isn't.
- **An exit counts against the read only when a present value doesn't reach it the same way.** It has to be in the arm the missing value took, or reached by no path where the value is present. So `log.Fatal(http.ListenAndServe(addr, nil))` at the end of `main` doesn't make every variable `main` reads required.
- **One way past is enough to default.** `if v == "" && strict { return err }` would default `v` when strict is false, and the rule reads it as unsettled only because `strict` decides nothing it can read.

The path engine leaves out an `if` whose arms both run on, since no exit depends on it. The rule reads those tests from the function's own branches: an arm that writes a default there defaults every later test of the read, and an arm that doesn't leaves the value missing for the next test.

A `panic` that a deferred `recover()` in the same function can stop is unsettled, since the function may return. A read whose function's paths the engine couldn't enumerate is unsettled too.

## What is left out

- `os.ExpandEnv("$HOME/.cache")` reads each variable written in its argument. A getter in a read chain says which argument is its key, and can't say the argument is a template with keys inside it, so the chain leaves it out. That needs a new kind of getter in `@suss/recognize`, for every language.
- `os.Getenv(licenseEnv)` with a constant key is a read with no name. The chain reads a getter's key only when the source writes it as a literal, the same in every language.
- A project helper such as `getEnv(key, fallback string)` reads the variable each caller passes. The chain has no `throughHelpers` link yet, since the fact source doesn't say which read sites take their key from a parameter.
- A read stored in a struct field and tested through it, as in `addr := Addr{Name: os.Getenv("X")}` then `if addr.Name == ""`, is unsettled.
- A name that is given a call's result, `v := strings.TrimSpace(os.Getenv("X"))`, is unsettled, since `v` is that result.
- A read passed to another package, such as the default of `flag.String("root", os.Getenv("ROOT"), "")`, is unsettled.
- A read tested against another operand that decides the outcome, `os.Getenv("CI") == "true" || local`, is unsettled even when both arms go on.
- A read with no test at all, used as it is, is unsettled.
- A read passed to a parse that fails on `""`, as `strconv.Atoi(os.Getenv("N"))` does, is unsettled, though the program refuses an empty value.
- A sentinel error, `return ErrMissing`, is unsettled, since the path reader settles only `errors.New`, `fmt.Errorf` and `nil`.
