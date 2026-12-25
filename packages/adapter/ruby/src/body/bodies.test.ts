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
