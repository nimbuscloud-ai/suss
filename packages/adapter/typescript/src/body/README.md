# The body of a function

This folder turns a file into bodies: one for the file, and one for each function and class in it. [The README in the resolution package](../../../../resolution/src/body/README.md) says what a body is. These are the parts that are special to TypeScript and JavaScript.

```ts
const label = order?.customer?.name ?? "nobody";
```

```
~ if not order is nothing
  ~ if not order.customer is nothing
    ~ write t2 = order.customer.name
    otherwise
    ~ write t2 = undefined
  otherwise
  ~ write t2 = undefined
~ write t1 = t2
~ if t1 is nothing
  ~ write t1 = "nobody"
~ declare label
  write label = t1
```

- One pass over the file finds which variable each name is, without the type checker. The steps of a body are made when somebody reads them, and `dropSteps` lets go of them.
- A `var` is declared at the start of its function, or of the file. A `let`, a `const` or a class is declared where it's written, so a loop makes a new one in each round.
- A function declaration gets its value before the first statement of its block, and imports come before that.
- A default runs when the value is undefined, whatever the caller passed. For a parameter that's `if t1 is left out`, since that's what a call can say.
- A field's first value is a step of the constructor, after `super()` and the parameters that are fields. A class without a constructor gets one that passes everything on. Static fields and `static { }` run in the body of the class.
- Inside `with (row) { }`, a read of any name can be a field of `row`, so its variable is unknown. A write can go to the variable or to the field.
- Types, interfaces and everything with `declare` have no steps.

`EXPRESSIONS` and `STATEMENTS` have an entry for each kind of syntax. A test fails when a new version of the compiler has a kind that isn't there.
