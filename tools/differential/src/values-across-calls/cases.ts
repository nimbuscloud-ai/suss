/**
 * Programs that are easy to get wrong when a call's effect is filled in
 * at the call: each has a request whose path depends on more than what
 * the called function ends with.
 *
 * `sends` is what the request marked in the title has in at least one run,
 * so a case that stops showing its point fails on its own.
 */

import type { LanguageName } from "./languages.js";
import type { Files } from "./writer.js";

export interface FixedCase {
  readonly sends: string;
  readonly files: Readonly<Record<LanguageName, Files>>;
}

export const CASES: Readonly<Record<string, FixedCase>> = {
  "a function gives back a shared value and then replaces it": {
    sends: "/orders",
    files: {
      javascript: {
        "main.ts": `
let queue = "/orders";

const swap = () => {
  const old = queue;
  queue = "/refunds";
  return old;
};

async function main() {
  await fetch(swap());
}

main();
`,
      },
      python: {
        "main.py": `
import httpx

queue = "/orders"


def swap():
    global queue
    old = queue
    queue = "/refunds"
    return old


def main():
    httpx.get(swap())


main()
`,
      },
      ruby: {
        "main.rb": `
require "faraday"

module Worker
  @queue = "/orders"

  def self.swap
    old = @queue
    @queue = "/refunds"
    old
  end

  def self.main
    Faraday.get(swap)
  end
end

Worker.main
`,
      },
    },
  },
  "a function writes a shared name and then calls itself": {
    sends: "/later",
    files: {
      javascript: {
        "main.ts": `
let mode = "/first";

function step(count) {
  const seen = mode;
  mode = "/later";
  return count > 0 ? step(count - 1) : seen;
}

async function main() {
  await fetch(step(1));
}

main();
`,
      },
      python: {
        "main.py": `
import httpx

mode = "/first"


def step(count):
    global mode
    seen = mode
    mode = "/later"
    return step(count - 1) if count > 0 else seen


def main():
    httpx.get(step(1))


main()
`,
      },
      ruby: {
        "main.rb": `
require "faraday"

module Worker
  @mode = "/first"

  def self.step(count)
    seen = @mode
    @mode = "/later"
    count > 0 ? step(count - 1) : seen
  end

  def self.main
    Faraday.get(step(1))
  end
end

Worker.main
`,
      },
    },
  },
  "nobody waits for the call that writes the name": {
    sends: "/old",
    files: {
      javascript: {
        "main.ts": `
import { pause } from "toolkit";

let token = "/old";

async function refresh() {
  await pause();
  token = "/new";
}

async function main() {
  refresh();
  await fetch(token);
}

main();
`,
      },
      python: {
        "main.py": `
import asyncio
import httpx
from toolkit import pause

token = "/old"


async def refresh():
    global token
    await pause()
    token = "/new"


async def main():
    asyncio.create_task(refresh())
    httpx.get(token)


asyncio.run(main())
`,
      },
      ruby: {
        "main.rb": `
require "faraday"
require "toolkit"

module Worker
  @token = "/old"

  def self.refresh
    Toolkit.pause
    @token = "/new"
  end

  def self.main
    Thread.new { refresh }
    Faraday.get(@token)
  end
end

Worker.main
`,
      },
    },
  },
  "the called function fails between two writes": {
    sends: "/half",
    files: {
      javascript: {
        "main.ts": `
import { check } from "toolkit";

let token = "/old";

const refresh = () => {
  token = "/half";
  check();
  token = "/new";
};

function main() {
  try {
    refresh();
  } catch {
    fetch(token);
  }
}

main();
`,
      },
      python: {
        "main.py": `
import httpx
from toolkit import check

token = "/old"


def refresh():
    global token
    token = "/half"
    check()
    token = "/new"


def main():
    try:
        refresh()
    except Exception:
        httpx.get(token)


main()
`,
      },
      ruby: {
        "main.rb": `
require "faraday"
require "toolkit"

module Worker
  @token = "/old"

  def self.refresh
    @token = "/half"
    Toolkit.check
    @token = "/new"
  end

  def self.main
    refresh
  rescue StandardError
    Faraday.get(@token)
  end
end

Worker.main
`,
      },
    },
  },
  "a stored function writes the name while the caller waits": {
    sends: "/new",
    files: {
      javascript: {
        "main.ts": `
import { pause } from "toolkit";

let token = "/old";

async function main() {
  setTimeout(() => {
    token = "/new";
  }, 0);
  await pause();
  await fetch(token);
}

main();
`,
      },
      python: {
        "main.py": `
import asyncio
import httpx
from toolkit import pause

token = "/old"


def renew():
    global token
    token = "/new"


async def main():
    asyncio.get_running_loop().call_soon(renew)
    await pause()
    httpx.get(token)


asyncio.run(main())
`,
      },
      ruby: {
        "main.rb": `
require "faraday"
require "toolkit"

module Worker
  @token = "/old"

  def self.main
    Thread.new { @token = "/new" }
    Toolkit.pause
    Faraday.get(@token)
  end
end

Worker.main
`,
      },
    },
  },
  "a caller passes one object for two parameters": {
    sends: "/shop",
    files: {
      javascript: {
        "main.ts": `
function setup(one, other) {
  one.url = "/admin";
  other.url = "/shop";
  fetch(one.url);
}

function main() {
  const conf = { url: "/start" };
  setup(conf, conf);
}

main();
`,
      },
      python: {
        "main.py": `
import httpx


def setup(one, other):
    one["url"] = "/admin"
    other["url"] = "/shop"
    httpx.get(one["url"])


def main():
    conf = {"url": "/start"}
    setup(conf, conf)


main()
`,
      },
      ruby: {
        "main.rb": `
require "faraday"

module Worker
  def self.setup(one, other)
    one[:url] = "/admin"
    other[:url] = "/shop"
    Faraday.get(one[:url])
  end

  def self.main
    conf = { url: "/start" }
    setup(conf, conf)
  end
end

Worker.main
`,
      },
    },
  },
  "a function makes a new object each time and also keeps the last one": {
    sends: "/admin",
    files: {
      javascript: {
        "main.ts": `
let last = null;

const make = () => {
  last = { url: "/start" };
  return last;
};

function main() {
  const one = make();
  one.url = "/admin";
  const other = make();
  other.url = "/shop";
  fetch(one.url);
}

main();
`,
      },
      python: {
        "main.py": `
import httpx

last = None


def make():
    global last
    last = {"url": "/start"}
    return last


def main():
    one = make()
    one["url"] = "/admin"
    other = make()
    other["url"] = "/shop"
    httpx.get(one["url"])


main()
`,
      },
      ruby: {
        "main.rb": `
require "faraday"

module Worker
  @last = nil

  def self.make
    @last = { url: "/start" }
    @last
  end

  def self.main
    one = make
    one[:url] = "/admin"
    other = make
    other[:url] = "/shop"
    Faraday.get(one[:url])
  end
end

Worker.main
`,
      },
    },
  },
  "a function gives the same object each time": {
    sends: "/shop",
    files: {
      javascript: {
        "main.ts": `
let client = null;

const getClient = () => {
  if (!client) {
    client = { url: "/start" };
  }
  return client;
};

function main() {
  const one = getClient();
  one.url = "/admin";
  const other = getClient();
  other.url = "/shop";
  fetch(one.url);
}

main();
`,
      },
      python: {
        "main.py": `
import httpx

client = None


def get_client():
    global client
    if client is None:
        client = {"url": "/start"}
    return client


def main():
    one = get_client()
    one["url"] = "/admin"
    other = get_client()
    other["url"] = "/shop"
    httpx.get(one["url"])


main()
`,
      },
      ruby: {
        "main.rb": `
require "faraday"

module Worker
  @client = nil

  def self.client
    @client ||= { url: "/start" }
  end

  def self.main
    one = client
    one[:url] = "/admin"
    other = client
    other[:url] = "/shop"
    Faraday.get(one[:url])
  end
end

Worker.main
`,
      },
    },
  },
  "a try around an async call that is given back without a wait": {
    sends: "/failed",
    files: {
      javascript: {
        "main.ts": `
import { pause } from "toolkit";

const safe = async (work) => {
  try {
    return work();
  } catch {
    return null;
  }
};

const reserve = async () => {
  await pause();
  throw new Error("stop");
};

async function main() {
  let path = "/fine";
  try {
    await safe(reserve);
  } catch {
    path = "/failed";
  }
  await fetch(path);
}

main();
`,
      },
      python: {
        "main.py": `
import asyncio
import httpx
from toolkit import pause


async def safe(work):
    try:
        return work()
    except Exception:
        return None


async def reserve():
    await pause()
    raise RuntimeError("stop")


async def main():
    path = "/fine"
    try:
        await (await safe(reserve))
    except Exception:
        path = "/failed"
    httpx.get(path)


asyncio.run(main())
`,
      },
      ruby: {
        "main.rb": `
require "faraday"
require "toolkit"

module Worker
  def self.safe(&work)
    Thread.new(&work)
  rescue StandardError
    nil
  end

  def self.reserve
    Toolkit.pause
    raise "stop"
  end

  def self.main
    path = "/fine"
    begin
      safe { reserve }.value
    rescue StandardError
      path = "/failed"
    end
    Faraday.get(path)
  end
end

Worker.main
`,
      },
    },
  },
  "two calls share a name that their caller can't see": {
    sends: "/new",
    files: {
      javascript: {
        "state.ts": `
let token = "/old";

export function setToken(value) {
  token = value;
}

export function load() {
  fetch(token);
}
`,
        "main.ts": `
import { load, setToken } from "./state.js";

function main() {
  setToken("/new");
  load();
}

main();
`,
      },
      python: {
        "state.py": `
import httpx

token = "/old"


def set_token(value):
    global token
    token = value


def load():
    httpx.get(token)
`,
        "main.py": `
from state import load, set_token


def main():
    set_token("/new")
    load()


main()
`,
      },
      ruby: {
        "state.rb": `
require "faraday"

module State
  @token = "/old"

  def self.token=(value)
    @token = value
  end

  def self.load
    Faraday.get(@token)
  end
end
`,
        "main.rb": `
require_relative "state"

module Worker
  def self.main
    State.token = "/new"
    State.load
  end
end

Worker.main
`,
      },
    },
  },
  "callback kept by library, run during another function's check": {
    sends: "/a",
    files: {
      javascript: {
        "main.ts": `
import { check, later } from "toolkit";

async function load(path) {
  await fetch(path);
}

async function other() {
  check();
  await load("/b");
}

async function main() {
  later(() => load("/a"));
  await other();
}

main();
`,
      },
      python: {
        "main.py": `
import httpx
from toolkit import check, later


def load(path):
    httpx.get(path)


def other():
    check()
    load("/b")


def main():
    later(lambda: load("/a"))
    other()


main()
`,
      },
      ruby: {
        "main.rb": `
require "faraday"
require "toolkit"

module Worker
  def self.load(path)
    Faraday.get(path)
  end

  def self.other
    Toolkit.check
    load("/b")
  end

  def self.main
    Toolkit.later { load("/a") }
    other
  end
end

Worker.main
`,
      },
    },
  },
  "two callers pass different method and path to one helper": {
    sends: "/orders",
    files: {
      javascript: {
        "main.ts": `
async function send(method, path) {
  await fetch(path, { method });
}

async function orders() {
  await send("GET", "/orders");
}

async function users() {
  await send("POST", "/users");
}

async function main() {
  await orders();
  await users();
}

main();
`,
      },
      python: {
        "main.py": `
import httpx


def send(method, path):
    httpx.request(method, path)


def orders():
    send("GET", "/orders")


def users():
    send("POST", "/users")


def main():
    orders()
    users()


main()
`,
      },
      ruby: {
        "main.rb": `
require "faraday"

module Worker
  def self.send_req(method, path)
    Faraday.run_request(method, path, nil, nil)
  end

  def self.orders
    send_req(:get, "/orders")
  end

  def self.users
    send_req(:post, "/users")
  end

  def self.main
    orders
    users
  end
end

Worker.main
`,
      },
    },
  },
};
