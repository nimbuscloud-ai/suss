/**
 * Limited framework stubs for running route-status programs in Express (JS),
 * FastAPI (Python), and Rails (Ruby).
 *
 * Each stub registers routes, invokes each handler, and writes down ONLY the
 * status that the code itself sends (`res.status(409).json(...)`,
 * `raise HTTPException(409)`, `render status: 409`, or a status written before
 * an explicit response/return). Framework-generated behavior such as an
 * uncaught 500 or a second response is intentionally left out.
 */

const JAVASCRIPT_STATUS = `
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const [folder, runs] = [process.argv[2], Number(process.argv[3])];
const runsByProgram = {}, strange = {};
let world;

const next = () => {
  world.state = (world.state + 0x6d2b79f5) >>> 0;
  let mixed = Math.imul(world.state ^ (world.state >>> 15), world.state | 1);
  mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)) ^ mixed;
  return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
};
const chance = (part) => next() < part;
const note = (said) => { strange[world.name] ??= said; };
const isPlanned = (error) => /^stop$/.test(error?.message);

function runKept() {
  if (world.kept.length === 0 || world.fuel-- <= 0) return;
  const at = Math.floor(next() * world.kept.length);
  const job = world.kept[at];
  if (chance(0.7)) world.kept.splice(at, 1);
  try { job(); } catch (error) { if (!isPlanned(error)) note(String(error)); }
}

const toolkit = {
  flag: () => world.fuel-- > 0 && chance(0.5),
  check: () => { if (chance(0.4)) runKept(); },
  later: (job) => { world.kept.push(job); },
  pause: () => new Promise((resolve) => {
    setImmediate(() => { if (chance(0.3)) runKept(); resolve(); });
  }),
};

const makeExpress = () => () => {
  const routes = [];
  const app = {
    _routes: routes,
    get: (routePath, handler) => { routes.push(["GET", routePath, handler]); },
    post: (routePath, handler) => { routes.push(["POST", routePath, handler]); },
  };
  world.apps.push(app);
  return app;
};

const compile = (name, file) => {
  const source = fs.readFileSync(path.join(folder, name, file), "utf8");
  const code = source
    .replace(/^import (\\w+) from "([^"]+)";$/gm, 'const $1 = require("$2");')
    .replace(/^import \\{(.*)\\} from "([^"]+)";$/gm, 'const {$1} = require("$2");')
    .replace(/^export /gm, "");
  return vm.runInThisContext(
    '(function (require) { "use strict"; ' + code + "\\n})",
    { filename: name + "/" + file },
  );
};

(async () => {
  for (const name of fs.readdirSync(folder).filter((one) => /^p\\d+$/.test(one))) {
    const records = [];
    const code = compile(name, "main.ts");
    for (let i = 0; i < runs; i++) {
      const run = [];
      const runKeys = new Set();
      world = { name, apps: [], state: Number(name.slice(1)) * 1009 + i * 7919, fuel: 40, kept: [] };
      const express = makeExpress();
      const modules = { express, toolkit };
      try {
        code((mod) => modules[mod]);
      } catch (error) {
        note(String(error));
      }
      for (const app of world.apps) {
        for (const [method, routePath, handler] of app._routes) {
          const routeKey = method + " " + routePath;
          let sent = false;
          const recordStatus = (codeValue) => {
            if (sent) return;
            sent = true;
            if (typeof codeValue !== "number") {
              note("a response without a numeric status");
              return;
            }
            const key = routeKey + "\\0" + codeValue;
            if (!runKeys.has(key)) {
              runKeys.add(key);
              run.push([routeKey, codeValue]);
            }
          };
          const res = {
            _status: 200,
            status(codeValue) { this._status = codeValue; return this; },
            json() { recordStatus(this._status); return this; },
            send() { recordStatus(this._status); return this; },
            sendStatus(codeValue) { recordStatus(codeValue); return this; },
          };
          try {
            const out = handler({}, res);
            if (out && typeof out.then === "function") {
              await out;
            }
          } catch (error) {
            if (!isPlanned(error) && typeof error?.status !== "number") {
              note(String(error));
            }
          }
        }
      }
      records.push(run);
    }
    runsByProgram[name] = records;
  }
  console.log(JSON.stringify({ runs: runsByProgram, strange }));
})();
`;

const PYTHON_STATUS = `
import asyncio, inspect, json, os, random, sys, types, warnings

warnings.simplefilter("ignore")
folder, runs = sys.argv[1], int(sys.argv[2])
runs_by_program, strange = {}, {}

class World: pass
world = World()

def note(said): strange.setdefault(world.name, said)
def chance(part): return world.random.random() < part

def run_kept():
    world.fuel -= 1
    if not world.kept or world.fuel < 0: return
    at = world.random.randrange(len(world.kept))
    job = world.kept[at]
    if chance(0.7): del world.kept[at]
    try: job()
    except Exception as error:
        note(f"{type(error).__name__}: {error}")

def flag():
    world.fuel -= 1
    return world.fuel > 0 and chance(0.5)

def check():
    if chance(0.4): run_kept()

def later(job):
    world.kept.append(job)

async def pause():
    await asyncio.sleep(0)
    if chance(0.3): run_kept()

class HTTPException(Exception):
    def __init__(self, status_code, detail=None):
        self.status_code = status_code
        self.detail = detail
        super().__init__(detail or str(status_code))

class JSONResponse:
    def __init__(self, content=None, status_code=200):
        self.content = content
        self.status_code = status_code

class Response:
    def __init__(self):
        self.status_code = None

class FastAPI:
    def __init__(self):
        self._routes = []
        world.apps.append(self)

    def get(self, route_path):
        def decorator(fn):
            self._routes.append(("GET", route_path, fn))
            return fn
        return decorator

    def post(self, route_path):
        def decorator(fn):
            self._routes.append(("POST", route_path, fn))
            return fn
        return decorator

def module(name, **items):
    made = types.ModuleType(name)
    made.__dict__.update(items)
    sys.modules[name] = made
    return made

module("toolkit", flag=flag, check=check, later=later, pause=pause)
module("fastapi", FastAPI=FastAPI, HTTPException=HTTPException, Response=Response)
module("fastapi.responses", JSONResponse=JSONResponse)

for name in os.listdir(folder):
    if not (name[0] == "p" and name[1:].isdigit()): continue
    world.name = name
    records = []
    main_path = os.path.join(folder, name, "main.py")
    code = compile(open(main_path).read(), main_path, "exec")
    for i in range(runs):
        run = []
        run_keys = set()
        world.apps = []
        world.random = random.Random(int(name[1:]) * 1009 + i * 7919)
        world.fuel, world.kept = 40, []
        made = module("main")
        try:
            exec(code, made.__dict__)
        except Exception as error:
            note(f"{type(error).__name__}: {error}")
        for app in world.apps:
            for method, route_path, fn in app._routes:
                route_key = f"{method} {route_path}"
                resp = Response()
                params = inspect.signature(fn).parameters
                kwargs = {"response": resp} if "response" in params else {}
                recorded = None
                try:
                    result = asyncio.run(fn(**kwargs)) if asyncio.iscoroutinefunction(fn) else fn(**kwargs)
                    if isinstance(result, JSONResponse):
                        recorded = result.status_code
                    elif resp.status_code is not None:
                        recorded = resp.status_code
                    elif result is not None:
                        recorded = 200
                except HTTPException as exc:
                    recorded = exc.status_code
                except Exception as error:
                    note(f"{type(error).__name__}: {error}")
                if recorded is not None:
                    if not isinstance(recorded, int):
                        note("a response without a numeric status")
                    else:
                        key = (route_key, recorded)
                        if key not in run_keys:
                            run_keys.add(key)
                            run.append([route_key, recorded])
        records.append(run)
    runs_by_program[name] = records
print(json.dumps({"runs": runs_by_program, "strange": strange}))
`;

const RUBY_STATUS = `
require "json"

FOLDER, RUNS = ARGV[0], ARGV[1].to_i
STRANGE = {}
World = Struct.new(:name, :random, :fuel, :kept)
$world = nil

def note(said) = (STRANGE[$world.name] ||= said)
def chance(part) = $world.random.rand < part

def run_kept
  $world.fuel -= 1
  return if $world.kept.empty? || $world.fuel < 0
  at = $world.random.rand($world.kept.size)
  job = $world.kept[at]
  $world.kept.delete_at(at) if chance(0.7)
  begin
    job.call
  rescue StandardError => error
    note("#{error.class}: #{error.message.lines.first}")
  end
end

module Toolkit
  def self.flag = (($world.fuel -= 1) > 0 && chance(0.5))
  def self.check = (run_kept if chance(0.4))
  def self.later(&job) = ($world.kept << job)
end

class StubResponse
  attr_accessor :status

  def initialize
    @status = 200
  end
end

class StubApplicationController
  attr_reader :response, :recorded_status

  def initialize
    @response = StubResponse.new
    @recorded_status = nil
  end

  def render(status: nil, json: nil, **_rest)
    return unless @recorded_status.nil?
    @recorded_status = status.nil? ? @response.status : status
  end

  def head(status)
    return unless @recorded_status.nil?
    @recorded_status = status
  end
end

class RouteCollector
  attr_reader :routes

  def initialize
    @routes = []
  end

  def get(route_path, to:)
    @routes << ["GET", route_path, to]
  end

  def post(route_path, to:)
    @routes << ["POST", route_path, to]
  end

  def draw(&block)
    instance_eval(&block)
  end
end

runs_by_program = {}
Dir.children(FOLDER).grep(/\\Ap\\d+\\z/).each do |name|
  records = []
  routes_file = File.join(FOLDER, name, "config", "routes.rb")
  controller_file = File.join(FOLDER, name, "app", "controllers", "items_controller.rb")
  routes_src = File.read(routes_file)
  controller_src = File.read(controller_file)

  RUNS.times do |i|
    run_log = []
    run_keys = {}
    $world = World.new(name, Random.new(name[1..].to_i * 1009 + i * 7919), 40, [])
    collector = RouteCollector.new
    rails_app = Struct.new(:routes).new(collector)
    rails_mod = Module.new
    rails_mod.define_singleton_method(:application) { rails_app }

    space = Module.new
    space.const_set(:Rails, rails_mod)
    space.const_set(:ApplicationController, StubApplicationController)
    space.const_set(:Toolkit, Toolkit)
    begin
      space.module_eval(routes_src, routes_file, 1)
      space.module_eval(controller_src, controller_file, 1)
    rescue StandardError, ScriptError => error
      note("#{error.class}: #{error.message.lines.first}")
    end

    collector.routes.each do |method, route_path, target|
      controller_name, action_name = target.split("#", 2)
      class_name = controller_name.split("_").map(&:capitalize).join + "Controller"
      route_key = "#{method} #{route_path}"
      begin
        klass = space.const_get(class_name)
        instance = klass.new
        instance.public_send(action_name)
        code = instance.recorded_status
        unless code.nil?
          if !code.is_a?(Integer)
            note("a response without a numeric status")
          else
            key = [route_key, code]
            unless run_keys[key]
              run_keys[key] = true
              run_log << [route_key, code]
            end
          end
        end
      rescue StandardError => error
        note("#{error.class}: #{error.message.lines.first}")
      end
    end
    records << run_log
  end
  runs_by_program[name] = records
end
puts JSON.generate({ runs: runs_by_program, strange: STRANGE })
`;

export const STATUS_RUNNERS = {
  javascript: JAVASCRIPT_STATUS,
  python: PYTHON_STATUS,
  ruby: RUBY_STATUS,
} as const;
