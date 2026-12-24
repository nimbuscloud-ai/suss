# One body for each function

An adapter turns the syntax of a file into bodies: one for each function, one for each class and one for the file itself. Everything after that is shared. `body.ts` has the type.

In the listings below, `t1` and `t2` are variables that nobody wrote. A step marked `~` isn't in the source either. It has the place of the syntax it's from.

## Keys

| What | Key |
|---|---|
| the body of a file | `src/orders.ts#` |
| a method | `src/orders.ts#OrderService>reserve` |
| a callback in it | `src/orders.ts#OrderService>reserve>rows.forEach`, and `~1` for the second one |
| a callback whose call starts with a plain text | `src/app.ts#app.get("/users")` |
| a step or an expression | `src/orders.ts#OrderService>reserve:17` |
| a variable | `src/orders.ts#OrderService>reserve/status`, and `~1` for a second one in an inner block |

- **A number counts what comes before it in the same body.** What's in an inner body doesn't count, so an edit in one function changes no key in another one. A comment or a new line changes no key at all.
- **A function is named after what it's written to, passed to or returned from.** In `app.get("/users", wrap(handler))` a function in place of `handler` is `app.get("/users").wrap`. Of a chain of calls only the last one counts.
- **Anything but a word is quoted.** `rows["a>b"] = function` is `rows."a>b"`. Without the quotes it would have the key of a function `b` in `rows.a`, and their facts would be mixed up.
- **Offsets into the file are only there to print lines.** `FilePlaces` has them by key, and it stays when the steps are dropped. No fact contains one.

## Making a body

An adapter makes a `MadeBody` for each function, class and file.

1. **It first finds out who declares each name.** That's one pass over a file. It calls `declare` for each variable, in the order of the source, and gives a function value its `reads` and `writes`: the variables of the bodies around it that it uses, or that a function in it uses. So "does any function write this variable?" needs no steps of an inner body.
2. **`contents` makes the steps,** when somebody reads them for the first time. It writes `NOT_COUNTED` for every number, and the shared code counts. Every step and expression is an object of its own, made by that call of `contents`. One that is in two places throws, and so does a function that is a value twice.
3. **`drop` lets go of the steps** once the facts of the body are stated. When somebody reads them again, `contents` runs again and every key comes out the same. `temporary` also gives the same variables again, because an inner body may read one.

Every path ends in a `return`, a `throw` or a `leave`. An adapter asks `runsToTheEnd(steps)` before it adds the `return` that nobody wrote, so a function whose `if` and `else` both return doesn't get one. `listingOf(body)` prints a body like the listings below, so that a test can compare a program with its steps.

## A `try`, and a branch inside an expression

```ts
export async function reserve(req, res) {
  let status = 200;
  try {
    const user = (await find(req.params.id)) ?? notFound();
    if (user.active && (await allowed(user))) {
      status = 201;
    }
  } catch (error) {
    if (!(error instanceof OutOfStock)) throw error;
    status = 409;
  } finally {
    await close();
  }
  return res.status(status).end();
}
```

```
function reserve(req, res), async
  declare status
  write status = 200
  try
    declare user
  ~ write t1 = wait find(req.params.id)
  ~ if t1 is nothing
  ~   write t2 = notFound()
    otherwise
  ~   write t2 = t1
    write user = t2
  ~ write t3 = user.active
  ~ if t3 is true
  ~   write t3 = wait allowed(user)
    if t3 is true
      write status = 201
  handler for every error
    declare error
    write error = caught
    if not error is a OutOfStock
      throw error
    write status = 409
  cleanup
    run wait close()
  return res.status(status).end()
```

- **An expression never contains a branch.** `??`, `&&`, `||`, `?:` and `?.` are written out before the statement, and so is everything that runs before them in the same statement.
- **The place of the second `if` is the whole condition,** so a summary still prints `user.active && (await allowed(user))` as one. Both arms of the `if` before it go on to the same step, so it adds no path.
- **A test keeps `&&` and `||`** when the parts after the first one only read, as in `if (user && user.active)`.
- **The body doesn't know that `notFound()` never comes back.** A pack says so, and the path engine asks at each call.

## A loop, two ways out of it, and a callback

```ts
export async function sendAll(ids, done) {
  let sent = 0;
  for (const id of ids) {
    const order = await load(id);
    if (!order) continue;
    order.items.forEach((item) => { if (item.ready) sent += 1; });
    if (sent > 100) break;
  }
  done?.(sent);
}
```

```
function sendAll(ids, done), async
  declare sent
  write sent = 0
~ block A
    loop over ids
  ~   block B
        declare id
        write id = item
        declare order
        write order = wait load(id)
        if not order is true
          leave B
        run order.items.forEach(function (item)
          if item.ready is true
            write sent = sent + 1
        ~ return undefined)
        if sent > 100
          leave A
~ if not done is nothing
    run done(sent)
~ return undefined
```

- **`sent` is the same variable in both functions,** since the inner body is written inside the outer one.
- **Each round has a new `id` and a new `order`,** because they're declared inside the loop.
- **The body doesn't say how often the callback runs.** That depends on `forEach`, so it comes from facts about the call.

## Defaults

```ts
export function publish(body, { queue = "orders", ...rest } = {}) {
  return sqs.sendMessage({ QueueUrl: queue, MessageBody: body, ...rest });
}
```

```
function publish(body, t1)
~ if t1 is left out
~   write t1 = {}
  declare queue
  write queue = t1.queue
~ if queue equals undefined
~   write queue = "orders"
  declare rest
  write rest = t1 without queue
  return sqs.sendMessage({ QueueUrl: queue, MessageBody: body, ...rest })
```

In TypeScript, `undefined` counts as left out. In Python the default is worked out where the `def` is, so its value is a variable of the body around the function.

## Python and Ruby

| Source | Body |
|---|---|
| `ids = [row.id for row in rows if row.ok]` | `~ write t1 = []`, `~ loop over rows` with `declare row`, `write row = item` and `if row.ok is true: write next place of t1 = row.id`, and then `write ids = t1`. This `row` is another variable than one around the comprehension |
| `(row.id for row in rows)` | a function that gives out `row.id`, called at once with `rows` |
| `rows += [2]` | `write rows = rows + [2]`, marked as a change of the value |
| `raise NotFound() from e` | `throw NotFound()` with the cause `e` |
| `super().find(id)`, and `super.find(id)` in TypeScript | a call of the member `find` of `super` |
| `def save(db: Session) -> Order` | a parameter with a type, and a return type on the body |
| `key in rows` | the test `key is in rows` |
| `when PAID` | the test `status fits PAID` |
| `class Order` a second time, `class << self` | a class value that opens `Order`, and one that opens the own class of `self` |
| `count = 1` in a Ruby class | a write to a variable that isn't a member |
| `pairs.each { \|name, id\| ... }` | a function whose body takes one list apart |
| `:"order_#{kind}"`, `{ id: 1 }` | a template that is a symbol, and a field whose key is a symbol |

## Go and Rust

No adapter makes these yet. Until a reader handles a call that runs at the end or separately, a return with several values, `caught` that stops the error, `either`, `behind`, `reference`, `part` or `is variant`, it treats them as `unknown`.

```go
func Save(o Order) (err error) {
  defer func() {
    if r := recover(); r != nil { err = fmt.Errorf("save: %v", r) }
  }()
  return store.Put(o)
}
```

```
function Save(o)
  run at the end (function ()
    declare r
    write r = caught, and stop it
    if not r is nothing
      write err = fmt.Errorf("save: %v", r)
  ~ return)()
  write err = store.Put(o)
  return, results err
```

`err` belongs to `Save`, and the return reads it once the deferred function is done.

| Source | Body |
|---|---|
| `for _, f := range files { defer f.Close() }` | `loop over files`, with `declare f`, `write f = item` and `run at the end f.Close()`. `f` is read when the round runs |
| `go watch(ctx, jobs)` | `run separately watch(ctx, jobs)` |
| `select { case job := <-jobs: ... case <-ctx.Done(): ... }` | a `switch` whose arms have the test `either`. The first has `takes: write job = wait jobs` |
| `return user, nil` | a `return` with two values |
| `let user = find(id)?;` | `~ write t1 = find(id)`, `~ if t1 is variant Err: return Err(From::from(t1 part 0))`, `write user = t1 part 0` |
| `let Some(cart) = user.cart else { return Err(Empty) };` | `~ write t1 = user.cart`, `if not t1 is variant Some: return Err(Empty)`, `write cart = t1 part 0` |
| `let total = { let sum = add(&cart); sum + fee };` | `write sum = add(reference to cart)`, `write total = sum + fee` |
| `match order { Order { status, .. } if status >= 400 => fail(status), _ => ok() }` | a `switch` with two arms. The first takes `status`, and its guard is `status >= 400`. Each arm writes `t1`, and `return t1` comes after |
