/**
 * The program in each language that runs a folder of generated ones many
 * times and writes down which path each request had. They are strings so
 * that this package stays TypeScript only.
 *
 * All three make the same choices at random, from a seed: what `flag()`
 * gives, which waiting piece of code goes on next, when a library runs a
 * function or changes an object it was given, and which calls fail. Every
 * order they pick is one that the language allows. A `main` that the file
 * doesn't run itself is called once, twice, or a second time while the
 * first call waits.
 */

const JAVASCRIPT = `
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const [folder, runs] = [process.argv[2], Number(process.argv[3])];
Error.stackTraceLimit = 64;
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
const isPlanned = (error) => /^stop$|properties of null/.test(error?.message);
const attempt = (work) => {
  try {
    const result = work();
    result?.then?.(undefined, (error) => { if (!isPlanned(error)) note(String(error)); });
    return result;
  } catch (error) {
    if (!isPlanned(error)) note(String(error));
  }
};
const mayFail = (part) => { if (world.throwing && chance(part)) throw new Error("stop"); };
function runKept() {
  if (world.kept.length === 0 || world.fuel-- <= 0) return;
  const at = Math.floor(next() * world.kept.length);
  const job = world.kept[at];
  if (chance(0.7)) world.kept.splice(at, 1);
  attempt(job);
}
const waiting = (part) => new Promise((resolve, reject) => {
  const fails = world.throwing && chance(part);
  world.tasks.push(() => (fails ? reject(new Error("stop")) : resolve({})));
});
const toolkit = {
  flag: () => world.fuel-- > 0 && chance(0.5),
  check: () => { if (chance(0.4)) runKept(); mayFail(0.4); },
  pause: () => waiting(0.1),
  later: (job) => { world.kept.push(job); },
  touch: (thing) => {
    const write = () => { thing.url = "/lib"; };
    const when = next();
    if (when < 0.33) write(); else if (when < 0.66) world.kept.push(write);
  },
};
const fetch = (sent, options) => {
  const method = String(options?.method ?? "GET").toUpperCase();
  const frames = [];
  for (const line of new Error().stack.split("\\n").slice(1)) {
    if (/\\brunKept\\b/.test(line)) break;
    const match = /p\\d+\\/(\\w+)\\.\\w+:(\\d+):/.exec(line);
    if (match) frames.push(match[1] + ":" + match[2]);
  }
  const at = frames[0];
  if (typeof sent !== "string") note("a request without a path");
  else if (at) {
    const callerFrames = [...new Set(frames.slice(1))];
    const key = at + "\\0" + method + "\\0" + sent + "\\0" + callerFrames.join(",");
    if (!world.runKeys.has(key)) {
      world.runKeys.add(key);
      world.run.push([at, method, sent, callerFrames]);
    }
  }
  return waiting(0.1);
};
const timer = (job) => { world.tasks.push(job); };

const compile = (name, file) => {
  const source = fs.readFileSync(path.join(folder, name, file + ".ts"), "utf8");
  const given = [...source.matchAll(/^export (?:async )?(?:function|class|const) (\\w+)/gm)].map((one) => one[1]);
  const code = source
    .replace(/^import \\{(.*)\\} from "(?:\\.\\/)?(\\w+)(?:\\.js)?";$/gm, 'const {$1} = require("$2");')
    .replace(/^export /gm, "");
  return vm.runInThisContext(
    '(function (require, fetch, setTimeout) { "use strict"; ' + code + "\\nreturn {" + given.join(", ") + "};\\n})",
    { filename: name + "/" + file + ".ts" },
  );
};
const settle = async () => {
  for (let i = 0; i < 300; i++) {
    await new Promise(setImmediate);
    const { tasks, kept } = world;
    if (tasks.length === 0 && kept.length === 0) return;
    if (tasks.length === 0 || (kept.length > 0 && chance(0.3))) runKept();
    else attempt(tasks.splice(Math.floor(next() * tasks.length), 1)[0]);
    if (world.fuel <= 0) world.kept = [];
  }
};
const start = async (made, i) => {
  if (made.main === undefined && made.Worker === undefined) return settle();
  const worker = made.Worker === undefined ? made : new made.Worker();
  const again = () => worker.main();
  attempt(again);
  if (i % 3 === 1) world.tasks.push(again);
  await settle();
  if (i % 3 === 2) { attempt(again); await settle(); }
};

process.on("unhandledRejection", (error) => { if (!isPlanned(error)) note(String(error)); });
(async () => {
  for (const name of fs.readdirSync(folder).filter((one) => /^p\\d+$/.test(one))) {
    const records = [];
    const files = ["state", "main"].filter((file) => fs.existsSync(path.join(folder, name, file + ".ts")));
    const codes = files.map((file) => [file, compile(name, file)]);
    for (let i = 0; i < runs; i++) {
      const run = [];
      world = { name, run, runKeys: new Set(), state: Number(name.slice(1)) * 1009 + i * 7919, fuel: 40, tasks: [], kept: [], throwing: i % 2 === 1 };
      const modules = { toolkit };
      let made = {};
      attempt(() => {
        for (const [file, code] of codes) {
          made = modules[file] = code((one) => modules[one], fetch, timer);
        }
      });
      await start(made, i);
      records.push(run);
    }
    runsByProgram[name] = records;
  }
  console.log(JSON.stringify({ runs: runsByProgram, strange }));
})();
`;

const PYTHON = `
import asyncio, json, os, random, sys, types, warnings

warnings.simplefilter("ignore")
folder, runs = sys.argv[1], int(sys.argv[2])
runs_by_program, strange = {}, {}

class World: pass
world = World()

def note(said): strange.setdefault(world.name, said)

def is_planned(error):
    return str(error) == "stop" or (isinstance(error, TypeError) and "'NoneType' object" in str(error))

def attempt(work):
    try: return work()
    except Exception as error:
        if not is_planned(error): note(f"{type(error).__name__}: {error}")

def chance(part): return world.random.random() < part
def may_fail(part):
    if world.throwing and chance(part): raise RuntimeError("stop")
def run_kept():
    world.fuel -= 1
    if not world.kept or world.fuel < 0: return
    at = world.random.randrange(len(world.kept))
    job = world.kept[at]
    if chance(0.7): del world.kept[at]
    attempt(job)

def flag():
    world.fuel -= 1
    return world.fuel > 0 and chance(0.5)
def check():
    if chance(0.4): run_kept()
    may_fail(0.4)
async def pause():
    for _ in range(world.random.randrange(4)):
        await asyncio.sleep(0)
        if chance(0.3): run_kept()
    may_fail(0.1)
def later(job): world.kept.append(job)
def touch(thing):
    def write(): thing["url"] = "/lib"
    when = world.random.random()
    if when < 0.33: write()
    elif when < 0.66: world.kept.append(write)
def record_send(verb, sent):
    prefix = os.path.join(folder, world.name) + os.sep
    frames = []
    frame = sys._getframe(2)
    while frame is not None:
        if frame.f_code.co_name == "run_kept":
            break
        fname = frame.f_code.co_filename
        if fname.startswith(prefix) and fname.endswith(".py"):
            base = os.path.basename(fname)[:-3]
            frames.append(f"{base}:{frame.f_lineno}")
        frame = frame.f_back
    if not isinstance(sent, str):
        note("a request without a path")
    elif frames:
        caller_frames = list(dict.fromkeys(frames[1:]))
        key = (frames[0], verb, sent, tuple(caller_frames))
        if key not in world.run_keys:
            world.run_keys.add(key)
            world.run.append([frames[0], verb, sent, caller_frames])
    may_fail(0.1)

def make_send(method):
    verb = method.upper()
    def send(sent):
        record_send(verb, sent)
    return send

def request_send(method, sent):
    record_send(str(method).upper(), sent)

def module(name, **items):
    made = types.ModuleType(name)
    made.__dict__.update(items)
    sys.modules[name] = made
    return made

module("toolkit", flag=flag, check=check, pause=pause, later=later, touch=touch)
module("httpx", request=request_send, **{m: make_send(m) for m in ("get", "post", "put", "delete", "patch", "head")})

def finish():
    while world.kept and world.fuel > 0: run_kept()

async def drive(main, how):
    async def once():
        try: await main()
        except Exception as error:
            if not is_planned(error): note(f"{type(error).__name__}: {error}")
    if how == 1: await asyncio.gather(once(), once())
    else: await once()
    for _ in range(12): await asyncio.sleep(0)
    if how == 2:
        await once()
        for _ in range(12): await asyncio.sleep(0)

def start(main, how):
    if asyncio.iscoroutinefunction(main):
        asyncio.run(drive(main, how))
        return
    for _ in range(1 if how == 0 else 2):
        attempt(main)
        if chance(0.5): run_kept()

for name in os.listdir(folder):
    if not (name[0] == "p" and name[1:].isdigit()): continue
    world.name = name
    records = []
    codes = []
    for file in ("state", "main"):
        at = os.path.join(folder, name, file + ".py")
        if os.path.exists(at): codes.append((file, compile(open(at).read(), at, "exec")))
    starts_itself = "\\nmain()" in open(at).read() or "\\nasyncio.run(" in open(at).read() or "\\nWorker()" in open(at).read()
    for i in range(runs):
        world.run, world.run_keys = [], set()
        world.random = random.Random(int(name[1:]) * 1009 + i * 7919)
        world.fuel, world.kept, world.throwing = 40, [], i % 2 == 1
        for file, code in codes:
            made = module(file)
            attempt(lambda: exec(code, made.__dict__))
        if not starts_itself and hasattr(made, "main"): start(made.main, i % 3)
        elif not starts_itself: start(made.Worker().main, i % 3)
        finish()
        records.append(world.run)
    runs_by_program[name] = records
print(json.dumps({"runs": runs_by_program, "strange": strange}))
`;

const RUBY = `
require "json"
require "fiber"

FOLDER, RUNS = ARGV[0], ARGV[1].to_i
STRANGE = {}
World = Struct.new(:name, :run, :run_keys, :random, :fuel, :tasks, :kept, :throwing)
$world = nil

def note(said) = (STRANGE[$world.name] ||= said)

def planned?(error)
  error.message == "stop" || (error.is_a?(NoMethodError) && error.receiver.nil?)
end

def attempt
  yield
rescue StandardError, SystemStackError, ScriptError => error
  note("#{error.class}: #{error.message.lines.first}") unless planned?(error)
end

def chance(part) = $world.random.rand < part
def may_fail(part) = ($world.throwing && chance(part) and raise("stop"))

def run_kept
  $world.fuel -= 1
  return if $world.kept.empty? || $world.fuel < 0
  at = $world.random.rand($world.kept.size)
  job = $world.kept[at]
  $world.kept.delete_at(at) if chance(0.7)
  attempt { job.call }
end

# Takes the place of Thread, so that one seed always gives the same order.
class Task
  def initialize(&work)
    @fiber = Fiber.new do
      begin
        @value = work.call
      rescue StandardError, SystemStackError => error
        @error = error
        note("#{error.class}: #{error.message.lines.first}") unless planned?(error)
      end
      @done = true
    end
    $world.tasks << self
    go_on if chance(0.5)
  end

  def value
    Fiber.current.equal?(ROOT) ? one_step : Fiber.yield until done?
    @error ? raise(@error) : @value
  end

  def done? = @done == true
  def go_on = (@fiber.resume unless done?)
end

ROOT = Fiber.current
def one_step
  $world.tasks.reject!(&:done?)
  run_kept if chance(0.3)
  $world.tasks.sample(random: $world.random)&.go_on
end
def give_way
  return Fiber.yield unless Fiber.current.equal?(ROOT)
  $world.random.rand(4).times { one_step }
end

module Toolkit
  def self.flag = (($world.fuel -= 1) > 0 && chance(0.5))
  def self.check
    run_kept if chance(0.4)
    may_fail(0.4)
  end
  def self.pause
    give_way
    may_fail(0.1)
  end
  def self.later(&job) = ($world.kept << job)
  def self.touch(thing)
    write = -> { thing[:url] = "/lib" }
    case $world.random.rand
    when 0..0.33 then write.call
    when 0.33..0.66 then $world.kept << write
    end
  end
end

module Faraday
  def self.record_send(verb, sent)
    prefix = File.join(FOLDER, $world.name, "")
    frames = []
    caller_locations(2).each do |loc|
      break if loc.base_label == "run_kept"
      next unless loc.path&.start_with?(prefix)
      frames << "#{File.basename(loc.path, ".rb")}:#{loc.lineno}"
    end
    if !sent.is_a?(String)
      note("a request without a path")
    elsif !frames.empty?
      caller_frames = frames[1..].uniq
      key = [frames.first, verb, sent, caller_frames]
      unless $world.run_keys[key]
        $world.run_keys[key] = true
        $world.run << [frames.first, verb, sent, caller_frames]
      end
    end
    may_fail(0.1)
  end

  def self.run_request(method, sent, *_rest)
    record_send(method.to_s.upcase, sent)
  end

  %i[get post put delete patch head].each do |method|
    verb = method.to_s.upcase
    define_singleton_method(method) { |sent| record_send(verb, sent) }
  end
end

def settle
  200.times do
    break if $world.tasks.empty? && $world.kept.empty?
    one_step
    $world.kept.clear if $world.fuel <= 0
  end
end

runs_by_program = {}
Dir.children(FOLDER).grep(/\\Ap\\d+\\z/).each do |name|
  records = []
  sources = %w[state main].map { |file| File.join(FOLDER, name, "#{file}.rb") }
                          .select { |file| File.exist?(file) }
                          .map { |file| [file, File.read(file)] }
  starts_itself = sources.last[1].match?(/^Worker(\\.new)?\\.main$/)
  RUNS.times do |i|
    run_log = []
    $world = World.new(name, run_log, {}, Random.new(name[1..].to_i * 1009 + i * 7919), 40, [], [], i.odd?)
    space = Module.new
    space.const_set(:Thread, Task)
    def space.require(*) = true
    def space.require_relative(*) = true
    attempt { sources.each { |file, source| space.module_eval(source, file, 1) } }
    unless starts_itself
      worker = space.const_get(:Worker)
      worker = worker.new if worker.is_a?(Class)
      if i % 3 == 1
        2.times { Task.new { worker.main } }
      else
        (1 + i % 3 / 2).times { attempt { worker.main } }
      end
    end
    settle
    records << run_log
  end
  runs_by_program[name] = records
end
puts JSON.generate({ runs: runs_by_program, strange: STRANGE })
`;

export const RUNNERS = {
  javascript: JAVASCRIPT,
  python: PYTHON,
  ruby: RUBY,
} as const;
