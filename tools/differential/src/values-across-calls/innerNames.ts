/**
 * Programs where a block, a loop or an inner function has a variable with
 * the name of one around it. Each sends `/refunds` from inside and `/orders`
 * after, so a value that goes to the other variable shows up in one of the
 * two. In the last one the block writes the outer variable itself.
 *
 * A language that can't write a case leaves it out. A Python `if` has no
 * names of its own, for example, and neither has a Ruby `begin`.
 */

import type { LanguageName } from "./languages.js";
import type { Files } from "./writer.js";

export interface InnerNameCase {
  readonly sends: string;
  readonly files: Partial<Readonly<Record<LanguageName, Files>>>;
}

const inMain = (body: string): Files => ({
  "main.ts": `
async function main(kind) {
  const path = "/orders";${body.trimEnd()}
  await fetch(path);
}

main("refund");
`,
});

export const INNER_NAMES: Readonly<Record<string, InnerNameCase>> = {
  "a block has its own variable with the name": {
    sends: "/orders",
    files: {
      javascript: inMain(`
  {
    const path = "/refunds";
    await fetch(path);
  }
`),
    },
  },
  "a branch has its own variable with the name": {
    sends: "/orders",
    files: {
      javascript: inMain(`
  if (kind === "refund") {
    const path = "/refunds";
    await fetch(path);
  }
`),
    },
  },
  "a switch has its own variable with the name": {
    sends: "/orders",
    files: {
      javascript: inMain(`
  switch (kind) {
    case "refund":
      const path = "/refunds";
      await fetch(path);
  }
`),
    },
  },
  "a case in braces has its own variable with the name": {
    sends: "/orders",
    files: {
      javascript: inMain(`
  switch (kind) {
    case "refund": {
      const path = "/refunds";
      await fetch(path);
    }
  }
`),
    },
  },
  "a try has its own variable with the name": {
    sends: "/orders",
    files: {
      javascript: inMain(`
  try {
    const path = "/refunds";
    await fetch(path);
  } finally {
    kind = "done";
  }
`),
    },
  },
  "a catch has its own variable with the name": {
    sends: "/orders",
    files: {
      javascript: inMain(`
  try {
    throw new Error(kind);
  } catch {
    const path = "/refunds";
    await fetch(path);
  }
`),
    },
  },
  "a loop gives each element the name": {
    sends: "/orders",
    files: {
      javascript: inMain(`
  for (const path of ["/refunds"]) {
    await fetch(path);
  }
`),
      python: {
        "main.py": `
import httpx


def main():
    path = "/orders"
    [httpx.get(path) for path in ["/refunds"]]
    httpx.get(path)


main()
`,
      },
      ruby: {
        "main.rb": `
require "faraday"

module Worker
  def self.main
    path = "/orders"
    ["/refunds"].each { |path| Faraday.get(path) }
    Faraday.get(path)
  end
end

Worker.main
`,
      },
    },
  },
  "an inner function has a parameter with the name": {
    sends: "/orders",
    files: {
      javascript: inMain(`
  const load = (path) => fetch(path);
  await load("/refunds");
`),
      python: {
        "main.py": `
import httpx


def main():
    path = "/orders"

    def load(path):
        httpx.get(path)

    load("/refunds")
    httpx.get(path)


main()
`,
      },
      ruby: {
        "main.rb": `
require "faraday"

module Worker
  def self.main
    path = "/orders"
    load = ->(path) { Faraday.get(path) }
    load.call("/refunds")
    Faraday.get(path)
  end
end

Worker.main
`,
      },
    },
  },
  "an inner function has its own variable with the name": {
    sends: "/orders",
    files: {
      javascript: inMain(`
  const load = () => {
    const path = "/refunds";
    return fetch(path);
  };
  await load();
`),
      python: {
        "main.py": `
import httpx


def main():
    path = "/orders"

    def load():
        path = "/refunds"
        httpx.get(path)

    load()
    httpx.get(path)


main()
`,
      },
      ruby: {
        "main.rb": `
require "faraday"

module Worker
  def self.main
    path = "/orders"
    1.times do |_; path|
      path = "/refunds"
      Faraday.get(path)
    end
    Faraday.get(path)
  end
end

Worker.main
`,
      },
    },
  },
  "a block writes the variable around it": {
    sends: "/orders",
    files: {
      javascript: {
        "main.ts": `
async function main() {
  let path = "/refunds";
  await fetch(path);
  {
    path = "/orders";
  }
  await fetch(path);
}

main();
`,
      },
      python: {
        "main.py": `
import httpx


def main():
    path = "/refunds"
    httpx.get(path)
    for path in ["/orders"]:
        pass
    httpx.get(path)


main()
`,
      },
      ruby: {
        "main.rb": `
require "faraday"

module Worker
  def self.main
    path = "/refunds"
    Faraday.get(path)
    1.times { path = "/orders" }
    Faraday.get(path)
  end
end

Worker.main
`,
      },
    },
  },
};
