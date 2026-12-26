import { describe, expect, it } from "vitest";

import { listingOf } from "@suss/resolution/body";

import { parseRuby } from "../parser.js";
import { bodiesIn } from "./index.js";

interface Program {
  readonly source: string;
  readonly listing: string;
}

/** Each program with its body as `listingOf` prints it. A line that starts with `~` is one nobody wrote. */
const PROGRAMS: Readonly<Record<string, Program>> = {
  "a method with a rescue that tries again, and an ensure": {
    source: `
class Orders < Base
  LIMIT = 3

  def reserve(order, *rows, tries: 0, **others, &done)
    tries += 1
    user = find(order.user_id) || missing
    @status = 201 if user.active? && allowed?(user)
  rescue Busy, *TAKEN => error
    retry if tries < LIMIT
    raise Conflict, "taken"
  else
    @status = 202
  ensure
    close
  end
end
`,
    listing: `
  write Orders = class(Base)
    class
        write LIMIT = 3
        write reserve = function
          function (order by position 0, rows by otherPositions, tries by name, others by otherNames, done by block)
            ~ if tries is left out
              ~ write tries = 0
              try
              ~ block A
                ~ loop
                  ~ block B
                      try
                        write tries = (tries + 1)
                      ~ write t1 = self.find(order.user_id())
                      ~ if not t1 is true
                        ~ write t1 = self.missing()
                        write user = t1
                      ~ write t2 = user.active?()
                      ~ if t2 is true
                        ~ write t2 = self.allowed?(user)
                        if t2 is true
                          write self.@status = 201
                      handler for Busy, unknown(TAKEN)
                        write error = caught
                        if tries < LIMIT
                          leave B
                        throw new Conflict("taken")
                      otherwise
                      ~ write t3 = 202
                        write self.@status = t3
                      ~ return t3
                    ~ leave A
              cleanup
                run self.close()
`,
  },

  "a block that goes on, stops the call and ends the method": {
    source: `
def first_bad(rows)
  found = rows.each do |row, (id, kind); seen|
    next if row.ok?
    break id if (seen = kind)
    return :unknown
  end
  found
end
`,
    listing: `
  write first_bad = function
    function (rows by position 0)
      ~ block A
        ~ write t2 = rows.each(&function)
            function (row by position 0, t1 by position 1)
                write id = t1[0]
                write kind = t1[1]
                if row.ok?() is true
                  return nil
              ~ write t3 = kind
                write seen = t3
              ~ write t2 = t3
                if t2 is true
                ~ write t2 = id
                  leave A
                return unknown
      ~ write t1 = t2
        write found = t1
      ~ return found
`,
  },

  "loops with redo, next and break": {
    source: `
def total(ids, limit)
  sum = 0
  sum += 1 while busy?
  for id in ids do
    redo if stale?(id)
    next if id.nil?
    break if sum > limit
    sum += id
  end
  begin
    step
  end until done?
  sum
end
`,
    listing: `
  write total = function
    function (ids by position 0, limit by position 1)
        write sum = 0
        loop while self.busy?() is true
          write sum = (sum + 1)
      ~ block A
          loop over ids
            write id = item
          ~ block B
            ~ loop
              ~ block C
                ~ block D
                    if self.stale?(id) is true
                      leave C
                    if id is nothing
                      leave D
                    if sum > limit
                      leave A
                    write sum = (sum + id)
                ~ leave B
        loop while not self.done?() is true, asked last
          run self.step()
      ~ return sum
`,
  },

  "case with when, and with patterns": {
    source: `
def label(status, order)
  text =
    case status
    when 200, 201 then "ok"
    when Billing, *CODES, (last = nil) then "paid"
    end
  case order
  in { id:, status: 400.. => code, **rest } if code > 3
    [id, rest]
  in [first, *others] | nil
    text
  in ^status
    unless text then "none" else text end
  end
end
`,
    listing: `
  write label = function
    function (status by position 0, order by position 1)
      ~ write t2 = status
        switch
          when (t2 equals 200 or t2 equals 201)
          ~ write t1 = "ok"
        ~ write t5 = ((t2 fits Billing or t2 is in CODES))
        ~ if not t5 is true
          ~ write t4 = nil
            write last = t4
          ~ write t3 = t4
          ~ write t5 = (t2 fits t3)
          when t5 is true
          ~ write t1 = "paid"
          whatever is left
          ~ write t1 = nil
        write text = t1
      ~ write t6 = order
        switch
          when (t6 has key id and t6 has key status and t6[status] fits (400 .. nil))
            write id = t6[id]
            write code = t6[status]
            write rest = t6 without [id], [status]
            and code > 3
          ~ return [id, rest]
          when (unknown(t6) is true or t6 is nothing)
          ~ unknown
              write first = t6[0]
              write others = t6 without 1 and 0
          ~ return text
          when t6 fits status
            if not text is true
            ~ return "none"
            otherwise
            ~ return text
          whatever is left
          ~ throw new NoMatchingPatternError(t6)
`,
  },

  "writes to anything but a local": {
    source: `
def update(order)
  @user ||= find_user
  @options[:limit] &&= 10
  first, (second, *rest), @last, order.name = *rows, 2
  name = @user&.name
end
`,
    listing: `
  write update = function
    function (order by position 0)
      ~ if not self.@user is true
          write self.@user = self.find_user()
      ~ write t1 = self.@options
      ~ write t2 = limit
      ~ if t1[t2] is true
          write t1[t2] = 10
      ~ write t3 = [...self.rows(), 2]
        write first = t3[0]
      ~ write t4 = t3[1]
        write second = t4[0]
        write rest = t4 without 1 and 0
        write self.@last = t3[2]
        write order.name = t3[3]
      ~ write t6 = self.@user
      ~ if t6 is nothing
        ~ write t5 = nil
        otherwise
        ~ write t5 = t6.name()
        write name = t5
      ~ return t5
`,
  },

  "super, yield, lambdas and parameters nobody wrote": {
    source: `
def index(first, page: 1)
  first += 1
  super
  yield first, page if block_given?
  double = ->(x, y = 2) { return x * y }
  other = lambda { |x| break x }
  rows.map { it.id }.zip(rows.map { _1 + _2 })
end
`,
    listing: `
  write index = function
    function (first by position 0, page by name, & by block)
      ~ if page is left out
        ~ write page = 1
        write first = (first + 1)
        run super.index(first, page=page, &&)
        if not & is left out
          run &(first, page)
        write double = function
          function (x by position 0, y by position 1)
            ~ if y is left out
              ~ write y = 2
              return (x * y)
        write other = function
          function (x by position 0)
              return x
      ~ return self.rows().map(&function).zip(self.rows().map(&function))
          function (it by position 0)
            ~ return it.id()
          function (_1 by position 0, _2 by position 1)
            ~ return (_1 + _2)
`,
  },

  "values that run in parts, and what suss has no steps for": {
    source: `
if /(?<year>\\d+)-(?<month>\\d+)/ =~ text
  puts year, month: month, **options, &done
end
z = Integer(year) rescue 0
sql = <<~SQL
  select #{z}
    from "#{table}"\\n
SQL
words = %w[a b]
pages = { 1 => :a, "b": 017, z: }
END { z = 1 }
`,
    listing: `
~ write t2 = ((?<year>\\d+)-(?<month>\\d+) =~ self.text())
~ write year = unknown(t2)
~ write month = unknown(t2)
~ write t1 = t2
  if t1 is true
    run self.puts(year, month=month, **self.options(), &self.done())
  try
  ~ write t3 = self.Integer(year)
  handler for StandardError
  ~ write t3 = 0
  write z = t3
  write sql = \`select {z}
  from "{self.table()}"

\`
  write words = ["a", "b"]
  write pages = {[1]: a, [b]: 15, [z]: z}
  run unknown(function)
    function ()
      ~ write t1 = 1
        write z = t1
      ~ return t1
`,
  },

  "what the parser couldn't place": {
    source: `
total = (1
total = 2
puts total
`,
    listing: `
  run self.total()
  unknown
    write total = 2
    run self.puts(total)
`,
  },

  "a block after brackets, which calls a method": {
    source: `
found = rows[1, *more] do |row|
  break row if row.ok?
end
rows[2] { |row| row.name }
`,
    listing: `
~ block A
  ~ write t2 = self.rows().[](1, *self.more(), &function)
      function (row by position 0)
          if row.ok?() is true
          ~ write t2 = row
            leave A
          otherwise
          ~ return nil
~ write t1 = t2
  write found = t1
  run self.rows().[](2, &function)
    function (row by position 0)
      ~ return row.name()
`,
  },

  "methods of an object, an alias and a method taken away": {
    source: `
class Order
  class << self
    def find(id) = lookup(id)
  end

  def self.build(rows) = new(rows)

  def total
    @total
  end
  alias sum total
  alias size length
  alias $before $after
  undef total, count
  private def paid? = state == :paid
end
class ::Billing::Invoice < Struct.new(:id)
end
kind = module Tools
end
`,
    listing: `
  write Order = class()
    class
        run class()
          class
              write find = function
                function (id by position 0)
                  ~ return self.lookup(id)
        write self.build = function
          function (rows by position 0)
            ~ return self.new(rows)
        write total = function
          function ()
            ~ return self.@total
        write sum = total
        write size = self.length
        write $before = $after
        unset total
        write paid? = function
          function ()
            ~ return (self.state() equals paid)
      ~ write t1 = paid?
        run self.private(t1)
  write Billing.Invoice = class(new Struct(id))
    class
  write Tools = class()
    class
~ write t1 = unknown()
  write kind = t1
`,
  },

  "writes that somebody uses the value of": {
    source: `
def set(user, rows)
  user&.name = find(1)
  user.total += 1
  rows[key] += 2
  a = b = 3
  c = (d ||= build)
  e = (user.count -= 1)
  first, last = pair
  list = *rows
  user&.limit ||= 4
  $calls += 1
  Limits::MOST ||= 5
end
`,
    listing: `
  write set = function
    function (user by position 0, rows by position 1)
        unknown
          write user.name = self.find(1)
      ~ write t1 = user
        write t1.total = (t1.total() + 1)
      ~ write t2 = rows
      ~ write t3 = self.key()
        write t2[t3] = (t2[t3] + 2)
      ~ write t5 = 3
        write b = t5
      ~ write t4 = t5
        write a = t4
      ~ write t7 = d
      ~ if not t7 is true
        ~ write t7 = self.build()
          write d = t7
      ~ write t6 = t7
        write c = t6
      ~ write t9 = user
      ~ write t10 = (t9.count() - 1)
        write t9.count = t10
      ~ write t8 = t10
        write e = t8
      ~ write t11 = self.pair()
        write first = t11[0]
        write last = t11[1]
        write list = [...rows]
        unknown
        ~ write t12 = user
        ~ if not t12.limit() is true
            write t12.limit = 4
        write $calls = ($calls + 1)
      ~ write t13 = Limits.MOST
      ~ if not t13 is true
        ~ write t13 = 5
          write Limits.MOST = t13
      ~ return t13
`,
  },

  "errors raised in several ways, and a begin that tries again": {
    source: `
def load(id, error)
  raise "no order #{id}" if id.nil?
  raise NotFound, "no order", caller if id == 0
  raise NotFound.new(id), cause: error if error
  raise Busy, "busy", retry_after: 3, cause: nil if busy?
  text = begin
    read(id)
  rescue Busy
    sleep 1
    retry
  end
  begin
    text
  rescue
    raise
  end
end
`,
    listing: `
  write load = function
    function (id by position 0, error by position 1)
        if id is nothing
          throw new RuntimeError(\`no order {id}\`)
        if id equals 0
          throw new NotFound("no order")
        if error is true
          throw new NotFound(id) because of error
        if self.busy?() is true
          throw new Busy("busy", **{[retry_after]: 3}) because of nil
      ~ block A
        ~ loop
          ~ block B
              try
              ~ write t1 = self.read(id)
              handler for Busy
                run self.sleep(1)
                leave B
            ~ leave A
        write text = t1
        try
        ~ return text
        handler for StandardError
          throw caught
`,
  },

  "tests that are methods, and comparisons": {
    source: `
def check(status, user, rows, &done)
  return 1 if status.nil? || rows.empty?
  return 2 if user.is_a?(Admin) and not user.kind_of?(Guest)
  return 3 if rows.key?(:id) or rows.has_key? "id"
  return 4 if [200, 201].include?(status)
  return 5 if CODES.include?(status)
  return 6 if [*CODES, 1].include?(status)
  return 7 if user&.nil?
  return 8 if rows.empty? { true }
  return 9 if user.is_a?(*KINDS)
  return 10 if rows.nil?(1)
  return 11 if status != 200 && status >= 100 && status <= 599
  return 12 if (200..299) === status
  return 13 if !(status == nil)
  return 14 if status & 1
end
start if block_given?
`,
    listing: `
  write check = function
    function (status by position 0, user by position 1, rows by position 2, done by block)
        if (status is nothing or rows is empty)
          return 1
        if (user is a Admin and not user is a Guest)
          return 2
        if (rows has key id or rows has key "id")
          return 3
        if status is one of 200, 201
          return 4
        if CODES.include?(status) is true
          return 5
        if [...CODES, 1].include?(status) is true
          return 6
      ~ write t2 = user
      ~ if t2 is nothing
        ~ write t1 = nil
        otherwise
        ~ write t1 = t2.nil?()
        if t1 is true
          return 7
        if rows.empty?(&function) is true
          function ()
            ~ return true
          return 8
        if user.is_a?(*KINDS) is true
          return 9
        if rows.nil?(1) is true
          return 10
        if ((not status equals 200 and status >= 100) and status <= 599)
          return 11
        if status fits (200 .. 299)
          return 12
        if not status is nothing
          return 13
        if (status & 1) is true
          return 14
        otherwise
        ~ return nil
  if self.block_given?() is true
    run self.start()
`,
  },

  "a value that's one of two, and a case nobody uses": {
    source: `
def pick(id, order)
  found = cached(id) || find(id)
  found && found.ready?
  find(id) or raise NotFound
  case
  when id > 3, *CHECKS then big
  when id < 0 then small
  end
  case order
  when Paid then ship
  end
  id > 3 ? big : small
end
`,
    listing: `
  write pick = function
    function (id by position 0, order by position 1)
      ~ write t1 = self.cached(id)
      ~ if not t1 is true
        ~ write t1 = self.find(id)
        write found = t1
        if found is true
          run found.ready?()
        if not self.find(id) is true
          throw NotFound
        switch
          when (id > 3 or unknown(CHECKS) is true)
            run self.big()
          when id < 0
            run self.small()
      ~ write t2 = order
        switch
          when t2 fits Paid
            run self.ship()
        if id > 3
        ~ return self.big()
        otherwise
        ~ return self.small()
`,
  },

  "patterns outside a case, and guards": {
    source: `
def fits(order, rows)
  order => { status: }
  if order in { id: Integer => id }
    use(id)
  end
  rows in all
  rows => kept
  case order
  in { id: } unless id.nil?
    id
  in found if found.ok?
    found
  end
  case order
  in 1 then one
  in other then other
  end
end
`,
    listing: `
  write fits = function
    function (order by position 0, rows by position 1)
      ~ write t1 = order
        switch
          when t1 has key status
            write status = t1[status]
          whatever is left
          ~ throw new NoMatchingPatternError(t1)
      ~ write t3 = order
        switch
          when (t3 has key id and t3[id] fits Integer)
            write id = t3[id]
          ~ write t2 = true
          whatever is left
          ~ write t2 = false
        if t2 is true
          run self.use(id)
      ~ write t4 = rows
        write all = t4
      ~ write t5 = rows
        write kept = t5
      ~ write t6 = order
        switch
          when t6 has key id
            write id = t6[id]
            and not id is nothing
          when true is true
            write found = t6
            and found.ok?() is true
          whatever is left
          ~ throw new NoMatchingPatternError(t6)
      ~ write t7 = order
        switch
          when t7 equals 1
          ~ return self.one()
          whatever is left
            write other = t7
          ~ return other
`,
  },

  "texts with escapes, values and lines": {
    source: `
plain = "a\\tb\\s\\u{1F600 41}\\x41\\101\\q"
wrong = "\\C-a"
sum = "total: #{log(1); 2} #{}"
symbol = :"by #{name}"
files = \`ls #{dir}\`
match = /^#{prefix}\\d+\\n/i
both = "a" 'b' "c#{1}"
words = %w[a#{1} b]
names = %i[one two]
letter = ?a
indented = <<-SQL
    select 1
    SQL
raw = <<~'SQL'
  select #{1}
    from x

SQL
starts = <<~TEXT
  #{first} and
    #{second}
TEXT
tabs = <<~TEXT
\ta
TEXT
`,
    listing: `
  write plain = "a\\tb 😀AAAq"
  write wrong = \`{unknown()}-a\`
  run self.log(1)
  write sum = \`total: {2} \`
  write symbol = \`by {self.name()}\`
  write files = unknown(\`ls {self.dir()}\`)
  write match = \`^{self.prefix()}\\d+\\n\`
  write both = \`abc{1}\`
  write words = ["a#{1}", "b"]
  write names = [one, two]
  write letter = "a"
  write indented = "    select 1\\n    "
  write raw = "select #{1}\\n  from x\\n\\n"
  write starts = \`{self.first()} and
  {self.second()}
\`
  write tabs = unknown("\\ta\\n")
`,
  },

  "records, lists and what a call gets": {
    source: `
def shape(rows, more)
  { **more, "a" => 1, b: 2, "c d": 3, [1] => 4, e: }
  [*rows, 1, b: 2, **more]
  call(1, "a" => 2, c: 3, **more, &:name)
  call(*rows, &more)
  {}
end
`,
    listing: `
  write shape = function
    function (rows by position 0, more by position 1)
        run {...more, a: 1, [b]: 2, [c d]: 3, [[1]]: 4, [e]: self.e()}
        run [...rows, 1, {[b]: 2, ...more}]
        run self.call(1, **{a: 2}, c=3, **more, &name)
        run self.call(*rows, &more)
      ~ return {}
`,
  },

  "loops with a value, two names or a block": {
    source: `
def walk(rows, state)
  until state.done?
    state.next
  end
  loop do
    break if state.done?
  end
  for a, (b, *c) in rows
    use a, b, c
  end
  x = while true do break 3 end
  x
end
`,
    listing: `
  write walk = function
    function (rows by position 0, state by position 1)
        loop while not state.done?() is true
          run state.next()
      ~ block A
          run self.loop(&function)
            function ()
                if state.done?() is true
                  leave A
                otherwise
                ~ return nil
        loop over rows
        ~ write t1 = item
          write a = t1[0]
        ~ write t2 = t1[1]
          write b = t2[0]
          write c = t2 without 1 and 0
          run self.use(a, b, c)
      ~ block B
          loop
          ~ write t4 = 3
            leave B
        ~ write t4 = nil
      ~ write t3 = t4
        write x = t3
      ~ return x
`,
  },

  "parameters nobody named, passed on": {
    source: `
def all(...)
  other(...)
  later { other(...) }
end

def some(*, **, &)
  other(*, **, &)
  row = { **, id: 1 }
end

def none(**nil)
  1
end
`,
    listing: `
  write all = function
    function (* by otherPositions, ** by otherNames, & by block)
        run self.other(**, ****, &&)
      ~ return self.later(&function)
          function ()
            ~ return self.other(**, ****, &&)
  write some = function
    function (* by otherPositions, ** by otherNames, & by block)
        run self.other(**, ****, &&)
      ~ write t1 = {...**, [id]: 1}
        write row = t1
      ~ return t1
  write none = function
    function ()
      ~ return 1
`,
  },

  "numbers, a class variable, and one of two values as an argument": {
    source: `
debt = -3
price = 1_000.5
less = -price
known = defined?(price)
@@count = 1
total = @@count
run(a || b)
run(!(a && b))
row = { Status:, id: 1 }
`,
    listing: `
  write debt = -3
  write price = 1000.5
  write less = -(price)
  write known = unknown()
  write self.@@count = 1
  write total = self.@@count
~ write t1 = self.a()
~ if not t1 is true
  ~ write t1 = self.b()
  run self.run(t1)
~ write t2 = self.a()
~ if t2 is true
  ~ write t2 = self.b()
  run self.run((not t2 is true))
  write row = {[Status]: Status, [id]: 1}
`,
  },

  "a break whose call is over, and one after a call that may not run": {
    source: `
later = proc { |row| break row if row }
other = Proc.new do
  break
end
found = rows&.find { |row| break row if row.ok? }
rows&.each { |row| break if row.ok? }
`,
    listing: `
  write later = function
    function (row by position 0)
        if row is true
          throw new LocalJumpError()
        otherwise
        ~ return nil
  write other = function
    function ()
        throw new LocalJumpError()
~ write t2 = self.rows()
~ if t2 is nothing
  ~ write t1 = nil
  otherwise
  ~ block A
    ~ write t3 = t2.find(&function)
        function (row by position 0)
            if row.ok?() is true
            ~ write t3 = row
              leave A
            otherwise
            ~ return nil
  ~ write t1 = t3
  write found = t1
~ write t4 = self.rows()
~ if t4 is nothing
  otherwise
  ~ block B
      run t4.each(&function)
        function (row by position 0)
            if row.ok?() is true
              leave B
            otherwise
            ~ return nil
`,
  },

  "what runs before the file, patterns in brackets, and several results": {
    source: `
log(1)
BEGIN { log(2) }
case status
in (200 | 201)
  1
in Integer | _
  2
end
def pair
  return id: 1, name: "a" if ok?
  return *rows, 1
end
`,
    listing: `
  run self.log(2)
  run self.log(1)
~ write t1 = self.status()
  switch
    when (t1 equals 200 or t1 equals 201)
    whatever is left
      write _ = t1
  write pair = function
    function ()
        if self.ok?() is true
          return {[id]: 1, [name]: "a"}
        return [...self.rows(), 1]
`,
  },

  "a text that starts with a value, and a write under a syntax error": {
    source: `
a = <<~TEXT
  #{one}
    two
TEXT
x = = 2
class
  y = 1
end
`,
    listing: `
  write a = \`{self.one()}
  two
\`
  write x = 2
  unknown
    run self.y()
`,
  },
};

describe("the body of a Ruby file", () => {
  it.each(Object.entries(PROGRAMS))("has %s", async (_name, program) => {
    const { rootNode } = await parseRuby(program.source);
    const { body } = bodiesIn("mod.rb", rootNode).file;
    expect(`\n${listingOf(body)}\n`).toBe(program.listing);
  });

  it.each([
    ["a write", "report(rows *(more) kept = rows"],
    ["a block", 'pages = { a: rows { name } def run "" end kept'],
    ["a method", "def run\nreport(&rows b\nkept\ndef self.stop() end"],
  ])("lists %s that the parser put in an odd place", async (_what, source) => {
    const { rootNode } = await parseRuby(source);
    const { body } = bodiesIn("mod.rb", rootNode).file;
    expect(() => listingOf(body)).not.toThrow();
  });
});
