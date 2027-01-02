import { afterAll, describe, expect, it } from "vitest";

import { packProject, removePackProjects } from "./__fixtures__/packProject.js";
import { copingAt } from "./defaulted.js";

afterAll(removePackProjects);

/** What the rule says about the `nth` call written as `read`, and the text of its fallback. */
async function copingOf(body: string, read: string, nth = 0) {
  const source = `package main

import (
	"cmp"
	"errors"
	"fmt"
	"log"
	"os"
	"strings"
)

var errUnset = errors.New("unset")

func serve(addr string) error { return nil }

func use(v string) {}

${body}
`;
  const at = await packProject({ "main.go": source });
  const node = at.node("main.go", read, "call_expression", nth);
  const found = copingAt(node, {
    names: at.names("main.go"),
    source: at.source,
  });
  return { coping: found.coping, fallback: found.fallback?.text ?? null };
}

describe("a read a missing value makes fail", () => {
  it("is required when the arm that tests it returns a new error", async () => {
    expect(
      await copingOf(
        `func dsn() (string, error) {
	url := os.Getenv("ORDERS_DSN")
	if url == "" {
		return "", errors.New("ORDERS_DSN is required")
	}
	return url, nil
}`,
        'os.Getenv("ORDERS_DSN")',
      ),
    ).toEqual({ coping: "required", fallback: null });
  });

  it("is required when the arm calls log.Fatal, panics or exits", async () => {
    const body = `func fatal() {
	if os.Getenv("A_KEY") == "" {
		log.Fatalf("A_KEY is required")
	}
}

func panics() string {
	v := os.Getenv("B_KEY")
	if len(v) == 0 {
		panic("B_KEY is required")
	}
	return v
}

func exits() {
	if _, ok := os.LookupEnv("C_KEY"); !ok {
		os.Exit(2)
	}
}`;
    expect(await copingOf(body, 'os.Getenv("A_KEY")')).toEqual({
      coping: "required",
      fallback: null,
    });
    expect(await copingOf(body, 'os.Getenv("B_KEY")')).toEqual({
      coping: "required",
      fallback: null,
    });
    expect(await copingOf(body, 'os.LookupEnv("C_KEY")')).toEqual({
      coping: "required",
      fallback: null,
    });
  });

  it("is required when only a missing value reaches the failing return after the test", async () => {
    expect(
      await copingOf(
        `func token() (string, error) {
	t := os.Getenv("RELAY_TOKEN")
	if t != "" {
		return t, nil
	}
	return "", fmt.Errorf("RELAY_TOKEN is not set")
}`,
        'os.Getenv("RELAY_TOKEN")',
      ),
    ).toEqual({ coping: "required", fallback: null });
  });

  it("is required when an earlier test only logs and a later one fails", async () => {
    expect(
      await copingOf(
        `func logged() (string, error) {
	key := os.Getenv("PAD_KEY")
	if key == "" {
		log.Print("PAD_KEY is not set")
	}
	if key == "" {
		return "", errors.New("PAD_KEY is required")
	}
	return key, nil
}`,
        'os.Getenv("PAD_KEY")',
      ),
    ).toEqual({ coping: "required", fallback: null });
  });

  it("is required when a later test sends a missing value to the failing return", async () => {
    const body = `func picked() error {
	v := os.Getenv("PAD_PICK")
	if v == "x" {
		return nil
	}
	if v == "" {
		return errors.New("PAD_PICK is required")
	}
	return nil
}

func cased() error {
	stage := os.Getenv("PAD_STAGE")
	switch {
	case stage == "dev" || stage == "test":
		return nil
	case stage == "", stage == "-":
		return errors.New("PAD_STAGE is required")
	}
	return nil
}`;
    expect(await copingOf(body, 'os.Getenv("PAD_PICK")')).toEqual({
      coping: "required",
      fallback: null,
    });
    expect(await copingOf(body, 'os.Getenv("PAD_STAGE")')).toEqual({
      coping: "required",
      fallback: null,
    });
  });

  it("reads a var spec, an empty value on the left, a negated length and an && a missing value fails", async () => {
    const body = `func spec() error {
	var key = os.Getenv("PAD_KEY")
	if "" == key {
		return errors.New("PAD_KEY is required")
	}
	return nil
}

func listed() error {
	var (
		user = os.Getenv("PAD_USER")
		pass = os.Getenv("PAD_PASS")
	)
	if !(len(user) > 0) {
		return errors.New("PAD_USER is required")
	}
	use(pass)
	return nil
}

func both() error {
	if v := os.Getenv("PAD_BOTH"); v != "" && v != "x" {
		return nil
	}
	return errors.New("PAD_BOTH is required")
}

func short() error {
	v := os.Getenv("PAD_SHORT")
	if len(v) < 1 || len(v) <= 0 || !(len(v) >= 1) {
		return errors.New("PAD_SHORT is required")
	}
	return nil
}

func flagged() error {
	if _, ok := os.LookupEnv("PAD_FLAG"); ok == false {
		return errors.New("PAD_FLAG is required")
	}
	return nil
}`;
    for (const read of [
      'os.Getenv("PAD_KEY")',
      'os.Getenv("PAD_USER")',
      'os.Getenv("PAD_BOTH")',
      'os.Getenv("PAD_SHORT")',
      'os.LookupEnv("PAD_FLAG")',
    ]) {
      expect(await copingOf(body, read)).toEqual({
        coping: "required",
        fallback: null,
      });
    }
  });

  it("is required when the test fails on a missing value whatever else it asks", async () => {
    expect(
      await copingOf(
        `func strictly(strict bool) error {
	if v := os.Getenv("QUEUE_URL"); v == "" || strict {
		return errors.New("no queue")
	}
	return nil
}`,
        'os.Getenv("QUEUE_URL")',
      ),
    ).toEqual({ coping: "required", fallback: null });
  });
});

describe("a read that is compared with a fixed value", () => {
  const coping = async (body: string) =>
    (await copingOf(`func run() {\n${body}\n}`, 'os.Getenv("MODE")')).coping;

  it("is defaulted when every use only compares it", async () => {
    const compared = [
      'mode := os.Getenv("MODE")\nif mode == "a" {\n\tserve("a")\n}',
      'mode := os.Getenv("MODE")\non := mode == "a"\nif on {\n\tserve("a")\n}',
      'on := strings.EqualFold(os.Getenv("MODE"), "true")\nfmt.Println(on)',
      'on := strings.ToLower(os.Getenv("MODE")) == "true"\nfmt.Println(on)',
    ];
    expect(await Promise.all(compared.map(coping))).toEqual(
      compared.map(() => "defaulted"),
    );
  });

  it("is required when the program also uses it where it may be missing", async () => {
    expect(
      await coping(
        'mode := os.Getenv("MODE")\nif mode == "a" {\n\tserve("a")\n}\nuse(mode)',
      ),
    ).toBe("required");
  });

  it("goes by the arm of a switch that uses it, since a missing value takes the default", async () => {
    const mode = 'mode := os.Getenv("MODE")\nswitch mode {\n';
    expect(
      await coping(`${mode}case "a":\n\tserve("a")\ndefault:\n\tuse(mode)\n}`),
    ).toBe("required");
    expect(
      await coping(`${mode}case "a":\n\tuse(mode)\ndefault:\n\tserve("b")\n}`),
    ).toBe("defaulted");
  });

  it("is defaulted when the program only throws the value away after the test", async () => {
    expect(
      await coping(
        'mode := os.Getenv("MODE")\nif mode == "a" {\n\tserve("a")\n}\n_ = mode',
      ),
    ).toBe("defaulted");
  });

  it("is required when the program fails on the outcome it kept", async () => {
    const failing = [
      'mode := os.Getenv("MODE")\non := mode == "a"\nif !on {\n\tpanic("off")\n}',
      'on := os.Getenv("MODE") == "a"\nif !on {\n\tlog.Fatal("off")\n}',
    ];
    expect(await Promise.all(failing.map(coping))).toEqual(
      failing.map(() => "required"),
    );
  });
});

describe("a read the program copes without", () => {
  it("is defaulted by an arm that writes a default, which is its fallback", async () => {
    expect(
      await copingOf(
        `func base() string {
	b := os.Getenv("ORDERS_URL")
	if b == "" {
		b = "http://localhost:8080"
	}
	return b
}`,
        'os.Getenv("ORDERS_URL")',
      ),
    ).toEqual({ coping: "defaulted", fallback: '"http://localhost:8080"' });
  });

  it("is defaulted when a later test sees the default rather than the missing value", async () => {
    expect(
      await copingOf(
        `func host() (string, error) {
	h := os.Getenv("PAD_HOST")
	if h == "" {
		h = "localhost"
	}
	if h == "nowhere" {
		return "", errors.New("bad host")
	}
	return h, nil
}`,
        'os.Getenv("PAD_HOST")',
      ),
    ).toEqual({ coping: "defaulted", fallback: '"localhost"' });
  });

  it("is defaulted when the failing return it reaches is one a set value reaches too", async () => {
    expect(
      await copingOf(
        `func run() error {
	mode := os.Getenv("PAD_RUN")
	if mode == "" {
		log.Print("no mode")
	} else if mode == "once" {
		return nil
	}
	return errors.New("stopped")
}`,
        'os.Getenv("PAD_RUN")',
      ),
    ).toEqual({ coping: "defaulted", fallback: null });
  });

  it("is defaulted by a LookupEnv whose flag picks a default", async () => {
    expect(
      await copingOf(
        `func region() string {
	r, found := os.LookupEnv("SHIP_REGION")
	if !found {
		r = "eu-west-1"
	}
	return r
}`,
        'os.LookupEnv("SHIP_REGION")',
      ),
    ).toEqual({ coping: "defaulted", fallback: '"eu-west-1"' });
  });

  it("is defaulted by cmp.Or, with the next argument as its fallback", async () => {
    expect(
      await copingOf(
        `func editor() string {
	return cmp.Or(os.Getenv("PAD_EDITOR"), "vi")
}`,
        'os.Getenv("PAD_EDITOR")',
      ),
    ).toEqual({ coping: "defaulted", fallback: '"vi"' });
  });

  it("is defaulted when a set value only turns something on", async () => {
    expect(
      await copingOf(
        `func main() {
	debug := false
	if os.Getenv("PAD_DEBUG") != "" {
		debug = true
	}
	_ = debug
	log.Fatal(serve(":80"))
}`,
        'os.Getenv("PAD_DEBUG")',
      ),
    ).toEqual({ coping: "defaulted", fallback: null });
  });

  it("is defaulted when the program keeps whether it is set", async () => {
    expect(
      await copingOf(
        `func notifying() bool {
	return os.Getenv("PAD_SOCKET") != ""
}`,
        'os.Getenv("PAD_SOCKET")',
      ),
    ).toEqual({ coping: "defaulted", fallback: null });
    expect(
      await copingOf(
        `func off() bool {
	return !((os.Getenv("PAD_OFF")) == "")
}`,
        'os.Getenv("PAD_OFF")',
      ),
    ).toEqual({ coping: "defaulted", fallback: null });
  });

  it("is defaulted when the arm that tests it returns with no error", async () => {
    expect(
      await copingOf(
        `func optional() error {
	hook := os.Getenv("PAD_HOOK")
	if hook == "" {
		return nil
	}
	use(hook)
	return nil
}

func quietly() {
	if os.Getenv("PAD_TRACE") == "" {
		return
	}
	use("trace")
}`,
        'os.Getenv("PAD_HOOK")',
      ),
    ).toEqual({ coping: "defaulted", fallback: null });
  });

  it("is defaulted inside the arm of an earlier test of the same variable", async () => {
    expect(
      await copingOf(
        `func guarded() {
	if os.Getenv("PAD_MODE") != "" {
		use(os.Getenv("PAD_MODE"))
	}
}`,
        'os.Getenv("PAD_MODE")',
        1,
      ),
    ).toEqual({ coping: "defaulted", fallback: null });
  });

  it("is defaulted by the empty case of a switch on it that writes a default", async () => {
    expect(
      await copingOf(
        `func mode() string {
	m := os.Getenv("PAD_STAGE")
	switch m {
	case "":
		m = "prod"
	case "dev", "test":
		use(m)
	}
	return m
}`,
        'os.Getenv("PAD_STAGE")',
      ),
    ).toEqual({ coping: "defaulted", fallback: '"prod"' });
  });
});

describe("a read the rule leaves unsettled", () => {
  it("is never tested", async () => {
    expect(
      await copingOf(
        `func listen() error {
	port := os.Getenv("PAD_PORT")
	return serve(":" + port)
}`,
        'os.Getenv("PAD_PORT")',
      ),
    ).toEqual({ coping: "unsettled", fallback: null });
  });

  it("is tested only before the read assigns the name again", async () => {
    expect(
      await copingOf(
        `func configFile(path string) string {
	if path != "" {
		return path
	}
	path = os.Getenv("PAD_CONFIG")
	use(path)
	return path
}`,
        'os.Getenv("PAD_CONFIG")',
      ),
    ).toEqual({ coping: "unsettled", fallback: null });
  });

  it("ends in a return of an error the path reader can't settle", async () => {
    expect(
      await copingOf(
        `func sentinel() error {
	if os.Getenv("PAD_SECRET") == "" {
		return errUnset
	}
	return nil
}`,
        'os.Getenv("PAD_SECRET")',
      ),
    ).toEqual({ coping: "unsettled", fallback: null });
  });

  it("panics where a deferred recover can stop it", async () => {
    expect(
      await copingOf(
        `func recovered() {
	defer func() { recover() }()
	if os.Getenv("PAD_LIMIT") == "" {
		panic("PAD_LIMIT is required")
	}
}`,
        'os.Getenv("PAD_LIMIT")',
      ),
    ).toEqual({ coping: "unsettled", fallback: null });
  });

  it("is tested together with something the rule can't read", async () => {
    expect(
      await copingOf(
        `func both(strict bool) error {
	if os.Getenv("PAD_REGION") == "" && strict {
		return errors.New("no region")
	}
	return nil
}`,
        'os.Getenv("PAD_REGION")',
      ),
    ).toEqual({ coping: "unsettled", fallback: null });
  });
});
