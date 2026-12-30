# How resolution follows a value

An adapter supplies facts about the source it read. The rules in `@suss/resolution` build one relation of steps over those facts, and callers read their answers out of it. The [README](./README.md) explains what the package is for.

## The facts an adapter supplies

Every relation an adapter adds to the store has a line below, and so
does every relation a rule reads that no rule derives. Before adding a
fact, look here for one that already says what you need. After adding
one, give it a line in its group. `npm run check:fact-vocabulary` fails
when a relation is missing, and when a line is left for a relation that
nothing emits or reads any more.

Every adapter keys an expression on its node: the file path and the
node's start and end offsets. The TypeScript adapter keys a name that
way too, and links each reference to its declaration with `binds`. The
Python and Ruby adapters key a name on the scope that declares it plus
the name, so every read of a name written once is the same key and needs
no `binds` row. A read of a name written more than once is keyed on the
node of the first read with the same value, except a Ruby constant's. `refersToParam`
accepts both spellings of a parameter read. A position or a count is
written as a decimal string.

A line that ends by naming adapters is a fact only those adapters
emit. The rest come from all three.

Values and objects:

```
func(f)                     f is a function
signatureOnly(f)            f is declared without a body, as in a
                            library's type declarations (TypeScript)
objectValue(o)              o is an object written out: a literal, or a
                            class, whose properties are its methods
writtenValue(x)             x is an expression written out in source
                            rather than a name for one
placeholderValue(x)         x is a written value a later write is
                            expected to replace, such as None, nil or
                            undefined
nullValue(x)                x is a `null` that counts as a value of its
                            own. A property read off it fails, so it
                            gives such a read no value (TypeScript)
holdsProperty(o, n, x)      object o has x under the name n. A Ruby
                            class or module has a class or module
                            nested in it under the nested one's name
dispatchedName(n)           a member named n is looked up on the
                            receiver's class when it is read, so a
                            subclass can override it. Every name but a
                            TypeScript #name and a Python __name, which
                            stay with the class that writes them
classSpelling(m, n)         m is what a class records its own member n
                            under, .read for read (Ruby, TypeScript)
declaresDefault(cls, n, x)  cls declares a default x for its field n,
                            which a constructor may replace (Python)
readsProperty(x, o, n)      x is the expression o.n, or o[n] with the
                            key written out
readsKeyed(site, o, x)      site reads the entry of o at the value of
                            x, where the source does not write the key
                            out
holdsUnderKey(o, x)         o is given x under a key the source computes,
                            as in o[k] = x, a dictionary entry whose key
                            is not a string, the element of a
                            comprehension, or Ruby's apps << x. A spread
                            of x into o, a JSX element given x as a prop
                            or a child, and Ruby's foo(&x) are stated
                            this way too, and so are a TypeScript map's
                            set(k, x), a value Go sends on a channel,
                            o <- x, and Go's o = append(o, x). passedOn
                            reads it, and a table read finds x as one of
                            the entries
readsEntry(site, o, n)      site reads the entry of o under the key n,
                            which the source writes out, as
                            params[:id]. The source walk reads it, and
                            so does a call that takes its function from
                            a table, which takes only an entry o is
                            written with under n, the way
                            choosesWrittenEntry does (Python, Ruby,
                            Rust, Go)
subscript(site, o, x)       site is o[x], whether or not the key x is
                            written out. When o's class says what a
                            subscript does, site is a call of that
                            method (Python, Ruby)
assigns(site, v)            site is the left side of a plain =, an
                            entry or a property, and v the value written
                            on the right, as in process.exitCode = v.
                            A runtime-read chain reads it to tell a write
                            from a read, and no rule reads it.
                            TypeScript states it when the site is stated
choosesEntry(site, o)       site reads one entry of o, or one of its
                            members, by a key the program works out at
                            run time: o[k] or a map's get(k) in
                            TypeScript, Python's getattr(o, k), or
                            Ruby's send(k). Any entry can be the one
choosesWrittenEntry(site, o)  the same read at a subscript, a dict's
                            get(k) or a hash's fetch(k), where only an
                            entry written into o can be the one: one
                            writtenEntryAt lists, or one a subscript
                            put there under a computed key. On a class
                            or an instance the language runs its
                            __getitem__ or [] method instead, which
                            never hands back a method o contains.
                            Go states it for an index, for the name a
                            range clause gives each element of o, and
                            for a receive from the channel o.
                            An adapter states this in place of
                            choosesEntry (Python, Ruby, Rust, Go)
choosesNamedEntry(site, o, n)  the same read, where the source says the
                            key is n or another name the site has a row
                            for: a key typed as a union of literals
                            (TypeScript), or a name written out in send
                            or getattr (Python, Ruby). An adapter states
                            this in place of choosesEntry
typesKeysOf(f, g)           a key that file g reads a table with has a
                            type written in file f, so an edit to f can
                            change the choosesNamedEntry rows of g. Both
                            are file paths. The store reads it to list
                            the files behind an answer, and no rule does
                            (TypeScript)
choosesEntryLike(site, o, p, s)  the same read, where the source writes the
                            start p and the end s of the key and computes
                            the rest, as send("complete_#{step}") or
                            getattr(self, f"on_{event}"). Only the reader
                            in dispatch.ts matches a name against p and s.
                            An adapter states this in place of
                            choosesEntry
collectionValue(c)          c builds a collection the program fills
                            through its methods, as new Map() does
                            (TypeScript)
writtenEntryAt(c, k, x, form)  the list or object c is written out with
                            the entry x at position k, counting its
                            entries in source order. form is value for an
                            entry written in place, whose name
                            holdsProperty or holdsUnderKey gives. form is
                            spread for [...xs], {...opts} or **opts, and
                            x is the collection whose entries all go at
                            k. The entries written in place are what a
                            Python or Ruby subscript can take, and
                            entryAt(site, held) reads them for that
computedKeyAt(o, k, x)      the entry at position k of the object o, as
                            writtenEntryAt counts them, is under the key
                            the expression x computes, as in
                            { [table]: rows }, {table: rows} in Python or
                            { TABLE => rows } in Ruby. An f-string or a
                            Ruby string with #{} in it is computed too.
                            The ops in @suss/recognize/ops read it, and
                            no rule does
partAt(t, k, s)             the template string t writes the text s at
                            position k, counting its parts and its holes
                            together in source order: a template literal,
                            an f-string, or a Ruby string or symbol with
                            #{} in it. A tagged template, sql`...`, has
                            its template's pieces under the whole
                            expression. The ops in @suss/recognize/ops
                            read it, and no rule does
holeAt(t, k, x)             the template t puts the value of x at position
                            k. Python and Ruby state each string of
                            adjacent strings, "a" f"{b}", as a hole of the
                            whole. The ops in @suss/recognize/ops read it,
                            and no rule does
compares(x, a, b)           the comparison x compares a with b, whatever
                            the operator, as User.id == user_id in
                            SQLAlchemy or price > 100 in a Sequel block.
                            a < b < c is two rows. The ops in
                            @suss/recognize/ops read it, and no rule does
                            (Python, Ruby)
comparesWith(x, a, o, b)    the same row as compares, with the operator
                            o written between a and b, `not in` with its
                            spaces collapsed. A query pins a column to a
                            value only under ==, so a pack that reads
                            the columns a condition pins needs it. The
                            ops in @suss/recognize/ops read it, and no
                            rule does (Python, Ruby)
converts(r, a, n)           the call r converts a to another type with
                            the language's own n, as Number(x), int(x)
                            or x.to_i. Only the source walk reads it
environmentObject(w)        w is written as the process environment
streamObject(w)             w is written as one of the process's output
                            streams and passed on, such as process.stdout,
                            sys.stdout or $stdout. A stream a method is
                            called on is passed nowhere and left out
```

Names:

```
binds(x, y)                 the name x is declared as y, or x is a
                            reference to the declaration y. A read of a
                            name written more than once binds to the
                            value it has there, or to the join of the
                            writes that may have given it one
readsName(r, x)             the read r of a name written more than once
                            is a read of x. No rule follows it, since r
                            binds to one of x's values.
                            declarationKeysOf reads it. Python and Ruby
                            state it for a name of the file only, which
                            another file can import
endsHolding(x, y)           the name x is written more than once and
                            is left with y once the writes have run.
                            valueLeftByWrites picks y
mayHold(x, y)               one write to x wrote y, and nothing says
                            which write ran last
writesAllStated(x)          every write to x states a value, so the
                            mayHold rows for x are all of them
writesUnstated(x)           a write to x states no value at all. The
                            value readers in this package read it, and
                            no rule does
setAgain(x, y)              x is a parameter, and its function sets it to
                            y, r in r = r.layer(auth) among them. Rust
                            states it, for a router that a function adds
                            to. No rule reads it
builtAgain(x, y)            x and y are two writes to one name that
                            build the same thing, y the later one. When
                            both are answers, answersFor sets x aside,
                            and no rule reads it
fallbackBranch(x, b)        x is a fallback expression, a || b or
                            a ?? b, or a or b in Python and Ruby, and b
                            is one of its branches. Python also states
                            (a) this way, whose one branch is a
conditionalBranch(x, b)     x is a conditional expression and b is one
                            of its branches, as in c ? a : b, a if c
                            else b, c && b, or a Ruby if, case or begin
                            used as a value. Every language keeps a
                            conditional a written value, which the value
                            evaluator reads with its test, so only
                            passedOn, heldBy, a call through a table read
                            in a branch, and the step to the class an arm
                            is one of read this
instanceOf(x, cls)          x is one of cls, and nothing says which: a
                            method's receiver, or a name Python
                            annotates with a type. cls can be a name
                            that leads to the class
```

Functions and parameters:

```
paramOf(f, k, p)            p is f's parameter at position k. A class
                            lists its constructor's parameters here. The
                            first eight entries of ...args and *args are
                            parameters too, under the key args[k]
paramNamed(f, n, p)         p is f's parameter called n, or the entry
                            called n of its **options, which has the key
                            options[n]. An adapter states the entries
                            that f reads, and addNamedRestEntry adds
                            another one
paramRestNamed(f, o)        o is f's **options, which gets every keyword
                            argument no other parameter takes. An
                            adapter leaves it out when f changes o
                            (Python, Ruby)
functionInTests(f)          f, a function or a class that lists its
                            constructor's parameters, is written in test
                            code, so a call in test code fills its
                            parameters too. TypeScript leaves out one with
                            no parameters, since no call fills those
paramDefault(p, d)          p takes the value d when a caller passes no
                            argument at all. Ruby states it for a lambda's
                            or a block's parameter only
handedIn(p, n)              the platform fills the parameter p with an
                            object of its own when it calls the unit, and
                            a read chain asks for it under the name n, as
                            with the env a Worker's fetch is handed. The
                            adapter states it when it claims a unit whose
                            spec lists the parameter. The read ops in
                            @suss/recognize/ops read it, and so does the
                            runtimeObject rule
decoratedWith(x, d)         x is written under the decorator whose
                            expression is the value d. TypeScript states
                            it for a class, a method, and a constructor
                            parameter whose decorator is a call. Python
                            states it for every decorator of a function
                            or a class, beside the call each decorator
                            makes. Ruby writes no decorators and states
                            none. The order is the decorators' source
                            order, read off d's key. The module ops'
                            decorated() reads it, and so does the rule
                            that fills a parameter from its decorator
                            (TypeScript, Python)
restOf(x, p)                x is the rest element of the object
                            destructure written as the parameter p,
                            ...rest in ({ a, ...rest }) =>. Stated with
                            binds, when a name refers to x. The value
                            ops' parameterAt reads it, and no rule does
                            (TypeScript)
elementOf(x, over)          the parameter, loop variable or block variable
                            x is given one element of the collection over
                            each time it runs: the first parameter of a
                            function written into map or forEach, the
                            variable a TypeScript for...of declares, the
                            target of a Python for statement or of a
                            comprehension's for, or the variable of a
                            Ruby map or each block that takes one. A Ruby
                            for loop is left out, since its variable
                            belongs to the method around it. Ruby's
                            define_method reader reads it, and so does
                            the rule for a call of x
eachElement(c, x)           every element of the collection c is built
                            from x. When c is a call, x is the function
                            it hands over and each element is what that
                            returns: xs.map(f), Python's map(f, xs), or a
                            Ruby map or collect block or &f. Otherwise x
                            is the expression each element is written as,
                            the body of a list, set or generator
                            comprehension. The ops in @suss/recognize/ops
                            read it, and no rule does
elementPartOf(x, over, k)   x is given the part under k of each element
                            of over, where the code takes the element
                            apart: ([name, kind]) or ({ id }) in a
                            callback's parameter or a for...of's head,
                            for name, kind in a for statement or a
                            comprehension, or |name, kind| and
                            |(name, kind)| in a Ruby block. k is a
                            position, or a property name for an object
                            pattern. A hash's elements are its key and
                            value pairs. Ruby's define_method reader
                            reads it, and no rule does
positionOf(i, x)            i is given the position in its collection of
                            the element x is given, or takes a part of:
                            the second parameter of a map or forEach
                            callback, the count enumerate gives a for
                            statement or a comprehension, or the second
                            variable of an
                            each_with_index block. No rule reads it yet
returnsValue(f, v)          f returns v. A Ruby block returns its last
                            expression to whatever runs it
yieldsValue(f, v)           f's body yields v. A Python generator's
                            caller gets the generator, so no rule treats
                            it as a return, and only passedOn reads it
runsHandedBlock(f, n)       the method f, written with the name n, runs
                            the block its caller hands it. No rule reads
                            it. The suppressing call reader does (Ruby)
runsHandedBlockAt(f, r)     f runs its handed block at r: a yield, a call
                            of the block parameter, or a call r hands the
                            block on to with &block, & or ... (Ruby)
runsHandedBlockUnder(r, c)  the run at r is written in the block of the
                            call c, or is c itself when r hands the block
                            on to c. No rule reads it (Ruby)
returnsClass(f, c)          f is annotated as returning c, and its body
                            states no value of its own
                            (TypeScript, Python)
returnsNamed(f, n)          f's return annotation is written n, read
                            through Optional and a forward reference's
                            quotes, whatever f's body returns. No rule
                            reads it. The storage reader matches it
                            against a pack's query types (Python)
containsFn(f, g)            g is declared inside f
inlineFn(g)                 g runs as part of the function it is written
                            in, as the adapter's summary of that function
                            reads it: an arrow or a function expression
                            in TypeScript, a lambda in Python, a block or a
                            lambda written as a call's argument in Ruby,
                            and a Go literal that is called where it is
                            written or passed to a call there. runsCall,
                            runsElement and the reach rules read it
startsTask(r, x)            the call r starts x as a task, which runs
                            beside the body r is written in. x is an
                            argument of r, as in Rust's tokio::spawn(x),
                            or a call, whose own arguments are still read
                            in place. A Go go statement's call starts
                            itself
noBody(f)                   the function f is declared with no body, such
                            as a Rust trait's method signature, a method
                            of a Go interface, or a Go function written
                            in assembly
noValue(d)                  d is where a field or a result of a function
                            is declared, which gives it a type and no
                            value. holdsProperty leads to d from the type
                            that declares the field (Go)
initializes(cls, f)         f runs when one of cls is made
getterOf(cls, n, f)         reading n on one of cls runs the getter f,
                            as a property does. holdsProperty gives
                            what f returns under n, so this is how a
                            write f makes to its receiver reaches cls
                            (Python)
storesProperty(r, n, x, k)  x is written to the property n of r. k is
                            receiver when r is a method writing its own
                            receiver's n, or the class for a TypeScript
                            field initializer. k is name when r is a
                            name that the body writing through it
                            declares, as in client.timeout = 5. k is
                            unplaced for any other write, such as one
                            through a parameter or one of several
                            writes that never settle. No rule places
                            an unplaced write on an object. passedOn
                            and heldBy read where the value went, and
                            storedAs under which name. TypeScript
                            states r["n"] = x this way too, since it
                            reads r["n"] as the property n, and
                            r[k] = x is holdsUnderKey
```

Calls:

```
call(r, c)                  r is a call whose callee is c, keyed as the
                            value the callee is written as
callArg(r, k, a)            r passes a at position k. When r spreads the
                            ...args or *args of the function around it, a
                            is the entry of that list. An argument after
                            a spread has no position
callSpreadAt(r, k, o)       r spreads the list o from position k on, and
                            o isn't a parameter whose entries are stated.
                            TypeScript and Ruby also state the spread
                            itself as the argument at k
callKeywordArg(r, n, a)     r passes a under the keyword n. Ruby 3.1's
                            f(n:) passes the local, method or constant
                            spelled n, and a is keyed the way f(n: n)
                            keys it. Ruby states a key written as a
                            string here as well. f(**{"n": a}) passes a
                            under n too (Python, Ruby)
callSpreadNamed(r, o)       r passes every entry of the dictionary o
                            under its name, as f(**o) does. A dictionary
                            written in the call gives callKeywordArg
                            instead (Python, Ruby)
callPairArg(r, k, v)        r passes the pair k => v, whose key is a value
                            rather than a keyword: a string, a constant
                            or any other expression, as in
                            mount Sidekiq::Web => "/sidekiq". The ops in
                            @suss/recognize/ops read it, and no rule does
                            (Ruby)
callArgCount(r, k)          r is written with k arguments, keyword ones
                            and a splat included (Python)
callOutsideMethod(r)        the call r is outside every method body. Ruby
                            states one for a call written as a statement
                            of a class body, which runs as the class loads
callOutsideTests(r)         the call r is written outside test code,
                            which isTestFile in @suss/behavioral-ir
                            decides from the file's path in its
                            project. Only such a call fills a
                            parameter of production code
callsChosenEntry(r)         the call r runs the member its own entry read
                            chooses, as Ruby's send(k) does (Ruby)
bodyCalls(f, c)             f's body calls the callee c, keyed the way
                            call keys that call's callee
makesCall(f, r)             the call r is written in f's own body. A loop
                            loopsOver lists is one of these calls
loopsOver(r, x)             the loop r goes over the value x, and calls
                            it when x is a function, as Go's
                            for range walk does. An adapter leaves out
                            a loop over a value declared as a collection
                            next to it (Go)
callAtLoad(m, r)            the call r is written in no function, and
                            runs as the file m loads. m is the file's
                            path. Other languages state none, since
                            their adapters read a file's own calls from
                            its syntax (Go)
bodyCallAt(f, k, r)         the call r is written as the k-th statement
                            of f's body, counting in source order through
                            the branches of a conditional and not into a
                            nested function or block. f is a function, a
                            class, a Ruby block, or a file under its
                            path. A TypeScript class's statements are
                            those of its static blocks. A bare name Ruby
                            runs as a method, such as skip with no
                            arguments, is a statement call here, and a
                            local read as a statement is not. makesCall
                            has no order, and reaches
                            into nested blocks and into arguments. The
                            ops in @suss/recognize/ops read it, and so
                            does classBodyCall
nestedBodyCall(r)           the call r, which bodyCallAt places among a
                            body's statements, is written inside another
                            statement of that body, such as an if, a try,
                            a with or a Ruby begin or loop, and not as
                            one of the body's own statements. The ops'
                            nestedBodyCall reads it, which is how a test
                            runner's skip counts only as a statement
callBlock(r, b)             the call r is written with the block b, which
                            is a function of its own, or which runs as
                            part of the class body around it, as a
                            declared body block such as included do
                            does. The ops in @suss/recognize/ops read it
                            to find the call that hands a block its
                            variable, and classBodyCall follows it into
                            the block when runsBlockInPlace(r) says r
                            runs it in place (Ruby)
runsBlockInPlace(r)         the call r runs its block where r is written,
                            before r returns: each, each_with_index,
                            each_with_object, each_pair, each_key,
                            each_value, map, times, tap, class_eval,
                            class_exec, module_eval, module_exec,
                            instance_eval and instance_exec, or a body
                            block a pack declares, such as included do,
                            where the class body reads it. Only
                            classBodyCall reads it (Ruby)
entersAs(y, r)              y is the name a block opens over the call
                            r, so entering r is what wrote y (Python)
entersValue(x)              a with statement enters x, which calls its
                            __enter__. Only passedOn reads it (Python)
exitCall(r)                 r ends the process, as a pack's exit
                            terminal says, and its first argument is
                            the exit code. The store seeds the exit code
                            question with it, and no rule reads it
                            (TypeScript)
exitCodeWrite(x)            x is assigned to where a pack says the exit
                            code goes, as in process.exitCode = x. The
                            store reads it the same way (TypeScript)
writesThrough(o, p)         an assignment's target is the dotted path p
                            read off o, a member read keyed as the value
                            it is: o is axios.defaults in
                            axios.defaults.baseURL = url, for the path
                            defaults.baseURL a client pack watches. The
                            store reads it, and no rule does
                            (TypeScript)
```

Classes:

```
extends(c, b)               class c is written as extending b. Ruby
                            records a module c includes the same way
prepends(c, m)              the Ruby class c prepends the module m, whose
                            methods Ruby looks up before c's own (Ruby)
embeds(c, b)                b, a base c extends, is the type of a field c
                            embeds, so a method c gets from b runs on the
                            value in that field (Go)
extendsNamed(c, n)          class c's base is written n, which is how a
                            pack matches a library base that no node in
                            the run declares. Only a base written as a
                            name or a dotted name has one, and a
                            subscripted base such as Repository[Model]
                            has the name of the class it subscripts
mixesInNamed(c, n)          class c includes a module written n, which is
                            how a pack matches a library module such as
                            Sidekiq::Job that no node in the run
                            declares (Ruby)
plainClass(c)               class c is written with no decorator, no
                            keyword such as metaclass=, and no base but
                            object, so nothing generates a constructor
                            from its fields (Python)
extendsOnly(c, b)           class c is written the same way but with b
                            as its only base, so c is plain when b is
                            (Python)
declaresName(c, n)          c declares a method n under a name the
                            source computes rather than writes out
                            (Ruby)
declaresAssociation(c, n, t)  class c declares an association n, and t
                            refers to the class it targets (Ruby)
fieldCall(c, n, callee, t)  c's field n is given a call of callee, and
                            t refers to the class n is about (Python)
classCallback(c, event, n, s, t)  c's body registers its own method n to
                            run on event, at the event's step s, as the
                            body's t-th method, with t negative for one
                            put in front of the others (Ruby)
classGivesBackOne(c, m)     c's body declares that calling m on c or a
                            class that inherits from or includes c gives
                            back one of that receiver class, as an
                            ActiveRecord scope returns a relation of the
                            model (Ruby)
selfReceiver(f, s, form)    the method f runs with the receiver s: the
                            class itself when form is class (a Ruby class
                            method, a Python classmethod's cls), or one
                            of it when form is instance. A subclass that
                            inherits f runs it with s set to the subclass.
                            TypeScript's s for a static method is the
                            class itself (Ruby, Python, TypeScript, Go)
interfaceType(t)            the type t is an interface or a trait, whose
                            members are the methods a type needs to
                            implement it (Go, Rust)
paramCount(m, k)            the method m, or the method m an interface
                            lists, takes k parameters, counting one that
                            is written with no name and a variadic one
                            (Go)
resultCount(m, k)           the method m, or the method m an interface
                            lists, gives back k results (Go)
methodType(m, p, t)         t is the type the method m takes at the
                            position p, 0, or gives back there, result 0.
                            Two methods with one type have the same t.
                            Not stated for a type the adapter can't tell
                            apart from every other, such as a type
                            parameter. For a method only its own package
                            can call, t is that package at the position
                            declared in (Go)
typeInTests(t)              the type t is declared in test code, or in a
                            mock or a test helper package, so production
                            code never calls through an interface into
                            it (Go, Rust)
libraryType(b)              b, a base written in the source, is a
                            standard library type whose methods the
                            adapter states, so a type that embeds b gets
                            only those from it (Go)
libraryMethod(b, n, k)      the standard library type b has the method
                            n, which takes k parameters (Go)
libraryValueType(t)         a value in the run may be of the standard
                            library type t, keyed by its path and name,
                            net/http.Client. Stated for each type with a
                            method of a name some interface lists, with
                            its libraryMethod rows (Go)
libraryImplements(i, t)     the library type t covers the interface i,
                            so a value typed i may be a t.
                            stateImplementations states it
soleImplementation(o, n, t) a call of the method n on an o runs t's. t is
                            the one type outside test code that
                            implements the interface o, or an interface
                            that o embeds and gets n from. An adapter
                            does not state it: stateImplementations works
                            it out from the facts above, once a run
promotesFrom(t, n, i)       the type t gets the method n from the
                            interface i it embeds, so a read of n off a t
                            is a read off an i.
                            stateImplementations states it (Go)
hiddenMember(t, n, m)       m is under the name n on a type whose members
                            t has, and t gets n from another one that is
                            fewer steps away. stateImplementations states
                            it for a type that embeds several (Go)
implementedBy(i, t, how)    t implements the interface i, how says in
                            which way: production, possible when t may
                            through a base whose methods are not known,
                            or tests. stateImplementations states it
interfaceEmbedsUnread(i)    the interface i embeds one that comes to no
                            type in the run and is no libraryType, so
                            not all of its methods are known.
                            stateImplementations states it
implementationsUnsure(i)    a value typed i may be of a type outside the
                            run, since no type in it surely implements i.
                            stateImplementations states it
implementationsStated(i)    stateImplementations worked out which types
                            implement the interface i, so a read off i
                            has an outcome
followedImplementation(i, n, t)
                            t is one of several types that implement the
                            interface i, and a call of the method n on
                            an i may be followed into t's.
                            stateImplementations states it
followsEveryImplementation(i, n)
                            those types are all an i can be, and each
                            has a function in the run for the method n.
                            stateImplementations states it
givenFunction(o, n, x, g)   x, which leads to the function g, is written
                            to the field n of o, or of a parameter that
                            o is passed to. reachedBodies states it
```

Modules:

```
imports(x, m, n)            x is the name n imported from module m. n
                            is * for the whole module and default for
                            its default export. A global that only
                            library declarations declare is imported
                            from GLOBAL_MODULE under its dotted name.
                            Ruby states only that: a constant whose
                            root no file in the run defines, under its
                            path, Aws::SQS::Client
namesPackage(x, m)          x is the name a file gives the package m,
                            and nothing else in the file is assigned to
                            it, so a call to x.f is a call to m's f.
                            A function's callers are found through it.
                            Python and TypeScript state only `imports`
                            for a whole module (Go)
exportsAs(m, n, v)          the file m exports v under the name n
marks(s, w)                 the scope s opens with the directive w,
                            "use server": s is a file or a function. A
                            discovery pattern reads it through the
                            module ops, and no rule does (TypeScript)
jsxElement(v, t)            v is a JSX element whose tag is written t,
                            the component it renders. A discovery
                            pattern reads it through the value ops, and
                            no rule does (TypeScript)
rendersElement(f, v)        the function f's own body writes the JSX
                            element v, which has a tag; a fragment has
                            none and is not stated. Stated where
                            makesCall is, with v's jsxElement and
                            jsxAttribute rows. Only runsElement reads it
                            (TypeScript)
writesElement(f, v)         the JSX element v is written inside the
                            function or the file f: in its own body, in
                            a function written inside it, or in an
                            attribute's value. A file is keyed by its
                            path. Each element also gets its
                            jsxElement(v, t) row
jsxAttribute(v, n, x)       the element v writes the attribute n, as the
                            source spells it, with the value x, keyed
                            after peelValue. An attribute written with
                            no value is its own x, which the fact source
                            reads as the literal true. The body walk and
                            the fact source state it the same way, so
                            one attribute has one row. A sub-unit hook
                            reads it through the elements a parent
                            renders, and no rule does
jsxSpread(v, x)             the element v spreads x into its props,
                            {...x}
jsxChild(v, k, c)           c reaches the element v as its child at
                            position k among what is written between its
                            tags: an element, a fragment, an expression,
                            or text other than whitespace. An empty
                            expression such as a comment is no child
jsxParent(v, p)             p is the nearest element written with
                            children that encloses the element v, at any
                            depth: through an expression, a function or
                            another element's attribute.
                            The fact source states writesElement,
                            jsxSpread, jsxChild and jsxParent for one
                            function when the value ops' elements(tag)
                            asks about it, and for one file when the
                            module ops' elements() does. The body walk
                            does not, so they are partial and no rule
                            reads them (TypeScript)
reExports(m, n, m2, n2)     m's n is m2's n2 (TypeScript)
exportsOver(m, n, m2)       reExportsAll(m, m2) doesn't bring in the
                            name n: m exports its own n, or m2 keeps n to
                            itself, such as export default or a private
                            Rust item. With m2 = m, m's own n is the one
                            left out, as when a Python star written after
                            it brings in another n. Stated before any
                            question is asked about the exports of m
reExportsAll(m, m2)         m forwards everything m2 exports: export *
                            from in TypeScript, from m2 import * in
                            Python
importsModule(f, m)         the file f imports the module m, as written.
                            A pack reader asks whether a file imports
                            its library with it, and no rule reads it
                            (Python)
importsFile(f, g)           the file f depends on the file g in the run:
                            an import that resolved to g in Python, and
                            in Ruby a require_relative of g or a
                            constant g defines. No rule reads it, and
                            the run lists each file's dependencies from
                            it with importedFilesByFile (Python, Ruby)
```

A pack states what it knows about its own library as words. Each
adapter converts its own pack type to `PackWords`, and `addPackWords`
adds these facts:

```
givesBackOne(base, m)       m on a class whose ancestry reaches the base
                            written base gives back one of that class
                            (Python, Ruby)
givesBackOneOfArgument(base, m, k)  the same, with the class passed at
                            position k (Python)
givesBackOneOfImport(mod, n, k)  the same, for the function n that
                            module mod exports, called on its own
                            (Python)
entersAsSelf(mod, n)        entering one of module mod's n gives back
                            that same object (Python)
makesWhenCalled(mod, n, mod2, n2)  calling one of module mod's n makes
                            one of module mod2's n2, so a subject
                            written as a call of what a call of mod's
                            n built is that construction (Python)
unwrapsByName(mod, n, k)    calling the n that module mod exports gives
                            back its argument at k. The TypeScript store
                            adds Object.assign under GLOBAL_MODULE on
                            every run
unwrapsWhenCalled(mod, n, k)  calling what the n that module mod exports
                            returned gives back that second call's
                            argument at k, as withPlugin(options)(config)
                            gives back config. A pack states it as an
                            unwrapsByName word with curried set
associationConstructor(mod, n)  a field given a call of the n that
                            module mod exports declares an association
                            (Python)
returnsReceiver(m)          calling a method named m hands back the
                            object it was called on. Each adapter adds
                            its language's own: bind in TypeScript,
                            freeze and dup in Ruby. A pack adds a name
                            only its library uses, as Fastify's
                            withTypeProvider (TypeScript, Ruby)
returnsReceiverAt(r)        the call r hands back the object it was
                            called on, where another call of a method
                            with that name runs the project's own (Rust)
bindsArgumentsFrom(m, k)    a call of a method named m gives back its
                            receiver with the arguments from position k
                            on already in place, as bind does from 1
                            (TypeScript)
runsReceiver(m)             a call of a method named m runs the function
                            it is called on, with a receiver as the
                            first argument, as call and apply do
                            (TypeScript)
runsForSubscript(m, form)   o[x] runs the method named m of o's class,
                            with x as the argument. form says whether o
                            is an instance or the class itself. An
                            instance's is [] in Ruby and __getitem__ in
                            Python, and Ruby's class method is .[]
suppliesParameter(mod, n)   a parameter decorated with a call of the n
                            that module mod exports takes that call as
                            its value (TypeScript)
```

A caller asks a question by adding a row to one of the relations in
`ASKING_RELATIONS`, such as `wanted(x)`. No rule derives those, and
the questions in `RESOLUTION_QUESTIONS` are the rules that read them.

`wanted(x)` asks everything the rules can say about x: what it resolves
to, what it comes to, what it is written as, what a call returns, and
more. A caller that reads only what x is written as asks
`wantedWritten(x)` instead. It fills the same answer relations as
`wanted` does for the written value: `wantedIsWrittenAs`,
`wantedFallbackBehind`, and the two relations about overridden members.
The walks behind the other answers are then never derived. The
TypeScript store asks this way for the values it reads as written. On
an 8,400-file TypeScript server with the packs `suss init` suggests,
the run read 16% fewer rows, with byte-identical summaries.

Some relations are one adapter's own. The adapter adds them to the
same store and reads them itself, or through a rule of its own, and no
shared rule reads them:

```
rbConstantName(c, q)        the constant defined at c is called q in
                            full, with every namespace around it (Ruby)
definesMethodFrom(c, x)     c (a class body or a class method) calls
                            define_method, and x is the argument that
                            gives the method its name. The adapter
                            settles x, once for each element of each
                            loop around it that elementOf or
                            elementPartOf states (and for a class
                            method, once per class-body call with its
                            arguments bound), and states declaresName
                            (Ruby)
```

`declaresName` is the only fact an adapter records after asking these
rules a question first. Ruby's `define_method(key)` puts a method on a
class under a name the source never writes out. Python's
`setattr(cls, name, fn)` and a computed class member in TypeScript do
the same, and neither of those adapters records one yet. The Ruby
adapter records where the name comes from and settles it through the
value evaluator, which reads these same facts. Then it records the name
it got. `wantedDeclaredName` returns that name next to the names written
out, so a caller asking which methods a class declares does not need to
know which kind each one is.

Another fact comes from a pack, for a wrapper whose body is not in the
source suss reads: `unwrapsByName(module, name, k)`. The rule matches a
call whose callee `comesFrom` that module and name, the same way every
other pack word keys on an import. So a namespace import matches
whatever the project calls it, and a local function with the same name
as the library's does not match. `comesFrom` reads a member of a
default import the way it reads a member of a namespace import, since a
CommonJS module hands its exports over as the default: after
`import React from "react"`, `React.memo` is react's `memo`, whether or
not React's types are installed.

The callee reaches the import through `comesFrom`, which follows the
`imports` facts, so those have to name the package however the import
reached it. The TypeScript adapter writes an import once under each
spelling: the resolved file, the specifier as written, its package part
(`pkg/esm` is `pkg`), and every package the imported declaration lives
in, which is what a project barrel hides. The checker finds that
package only when it is installed, so a name asked about through
`wantedComesFrom` also comes from what the barrel forwards, through
`moduleForwards` over the barrel's `reExports`, the way the call-origin
question already reads it. A module forwards an export the same way
when the export is a name written once with an import, as in `export
const useMyEffect = useEffect`, or is the import itself, which is how
Python states `open_db = connect` and every name a module imports. A
name written again is not forwarded, since which write a caller sees
is not settled. A relative import that
resolves to no file is recorded under the absolute path it points at as
well, so a pack can ask about a directory a code generator has not
written yet. A declaration a library's own
`.d.ts` file makes at the top of a module or namespace is recorded as
that library's name too. That covers a member of a namespace a barrel
re-exports, a member of a default import of a module written with
`export =`, and a global a package declares. An `import("./run.js")`
call with a written specifier is recorded the way the static import
would be: `const mod = await import(...)` as `import * as mod`, and
`const { runCli } = await import(...)` as a named import of `runCli`.
The call itself is recorded as a namespace import too, for a member
read straight off it, and so is each reference to `mod`. A value that
leads to the module some other way, such as the parameter of
`.then((mod) => mod.runCli())`, gets there through `moduleBehind`. The
Python adapter writes
every import under the module as written, and under the file as well
when the import resolves to one.

A global the language declares has no module at all, so the adapter
records a callee that only library declaration files declare under
`GLOBAL_MODULE` and its dotted name: `Object.assign` comes from
`global`'s `Object.assign`. The TypeScript store declares
`Object.assign` as handing back argument 0 on every run, as behavior of
the language rather than of a pack.

`Object.assign({}, a, b)` copies onto the empty object and hands that
back, and the empty literal describes none of what the call returns. So
the rule takes the step only when the argument describes a value: a
function, a written value, an object with something in it, an import, or
a name that steps somewhere. A negated `objectValue` would say it more
directly, but the demand rewrite refuses any negation, so
`describesValue` lists the kinds that do. An object written with
properties stays in, since a pack's wrapper can hand one back as it is:
`createRoute({ method, path })` in `@hono/zod-openapi` is the route.

A dependency injection container builds some constructor arguments
itself. In `constructor(@InjectRepository(Order) private repo:
Repository<Order>)` the library makes the repository, and no class in
the run describes it. The decorator call is what says which repository
it is, so a pack states `suppliesParameter(module, name)` for each
decorator that fills its parameter, and a rule steps from the parameter
to the call. `this.repo` is then written as `InjectRepository(Order)`,
and a pack reads the entity off that call the way the Mongoose pack
reads a model off `model("User", schema)`. The rule matches the
decorator by the module it came from, as the declared wrapper does. The
adapter states `decoratedWith` for a constructor parameter and not for a
method's, since a method parameter's decorator, such as `@Body()`,
describes a request and not an object the container built. The rule
also requires a `paramOf` row, so a class or a method written under the
same decorator never becomes that decorator's call.

Every fact a pack declares goes in through `addPackWords`, which takes
the declarations in one format for every language. Each adapter
converts its own pack type to that format. A new pack word is then
written once, in this package, and every language gets it.

A third pack fact exists for the same reason. `givesBackOne(base, m)`
means that calling `m` on a class whose ancestry reaches the base
written as `base` returns one of that class. A Rails finder needs it:
the library declares `find`, and the project's model never mentions it.
`libraryBase` walks `extends` up to the name that no node in the run
defines, so a model two or ten classes below `ActiveRecord::Base`
matches the same way. The step ends on the class again, so steps chain:
`Account.where(x)` is one Account, and `first` read off that is one
Account too.

Matching on the base keeps out a project class on an unrelated
hierarchy that writes its own `find`. The declared wrapper matches on
the module its callee comes from for the same reason. A class that
overrides a declared method gets two steps: the declared one, and the
one through the method it wrote. When the method it wrote returns one
of the class, the two steps agree and the caller sees one answer. When
it returns something else, the caller sees two answers, and its
single-answer policy refuses the pair. Letting the written method win
would need a negated literal on `contains`. Since `contains` is derived
from `comesTo`, the rule set would stop being stratifiable. The
on-demand rewrite refuses any negation anyway, before the engine gets as
far as stratifying.

A project often moves part of a query into a helper that takes the
relation and gives back a narrower one:

```ruby
def filter_logs(logs, params)
  logs.where(open: true).order(:id)
end

logs = filter_logs(Log.joins(:user), params)
logs.to_a
```

Inside the helper `logs` has no class, since every caller passes its
own. `queryOnParam(value, param, base)` therefore says only that `value`
is a declared method called on the parameter, or on another such query.
When the helper returns one, a call of it steps to the class of the
argument at that parameter. Each call reads its own argument, so two
callers with different models keep their own class. A helper that hands
its parameter to another helper is followed the same way. So is one that
ends in an `if` or a `case`, when one arm is such a query or the
parameter itself. In Python,
`query = filter_orders(session.query(Order), params)` goes through the
same rules.

SQLAlchemy and SQLModel take the class as an argument instead of as the
receiver: `session.get(User, id)`, `session.query(User)`,
`select(User)`. Two more pack facts cover that.
`givesBackOneOfArgument(base, m, k)` means that calling `m` with a
class that reaches the base at position `k` returns one of that class.
`givesBackOneOfImport(module, n, k)` means the same for a function
called by itself, such as `select(User)`. The first matches on the base
the argument reaches, which keeps a call of `dict.get` out. The second
matches on the module the function was imported from, as the declared
wrapper does, because a project can write a `select` of its own.

Once the class is settled, the rest of the chain works like a Rails
finder, and `givesBackOne` covers it. `where`, `filter` and `order_by`
return one of the class, and so do `first`, `one` and `all`.

`libraryBase` finds the name in three ways: a base the source writes as
a name (`extendsNamed`), a base that some project class in between
extends, and a base a library returns from a call. The last is
SQLAlchemy's `Base = declarative_base()`, where the walk stops at the
call and the imported function is the name to match on.

Every language with models has associations: a field on one class whose
value is one or many instances of another. Rails declares one as
`has_many :statuses`, and SQLModel as
`items: list[Item] = Relationship(...)`. In both, reading that name off
an instance returns the other model. An adapter can record an
association in one of two ways, and both end up in `contains`.

An adapter that reads the declaration itself records
`declaresAssociation(cls, n, t)`. Here `t` is a reference that the
run's own bindings settle on the target class. In some languages the
declaration is an ordinary assignment. An adapter for one of those
records `fieldCall(cls, n, callee, t)` for every class-body field whose
value is a call, and a pack declares which callable makes that field an
association with `associationConstructor(module, name)`. The rule joins
the callee through `comesFrom`, as the declared import finder does, so
a project function named `relationship` matches nothing. The adapter
records the field in either case and a rule decides whether it is an
association, so the adapter does no matching of its own.

Both kinds feed `contains` instead of a step of their own, because
`contains` already walks the ancestry. A model that gets its
associations from a concern or a base class declares them too, and a
property read already steps to whatever `contains` returns. The target
is the class itself, so a finder chains on from there:
`@account.statuses.find(id)` is one Status.

They feed `contains` directly, with no relation in between that defines
an association. `declaresAssociation`, `fieldCall` and
`associationConstructor` stay as facts that an adapter records and the
rules only read, like `holdsProperty`. If one of an adapter's relations
also had a rule deriving it, the demand rewrite would empty it between
questions, and the adapter's facts would go with it. The rewrite is
allowed to do that to any relation derived on demand.

No fact records whether an association is a collection. A relation and
a single record settle on the same class today, in the same way that
`Account.where(x)` and `Account.find(x)` both do, so no rule needs the
difference.

`holdsProperty` is a fact that an adapter records and the rules only
read. What a value contains, including what its base classes contain,
is derived as `contains`, so a method a base declares is found on a
subclass that never overrode it. Deriving those rows into
`holdsProperty` would turn it into a derived relation, and the on-demand
rewrite would then fill it only in answer to a demand that nothing
generates.

A method that a subclass overrides is contained twice, once from the
subclass and once from its base. Preferring the subclass's own would
need a negated `contains`, which the demand rewrite refuses. So the rules
record the override beside `contains`, and the caller picking one answer
applies it:

```
overrides(m, n, h)          a class declares m under the name n itself,
                            and one of its bases contains h under n
readsOverridden(x, obj, h)  the read x finds h on obj, and obj contains
                            a member that overrides h
readsFrom(x, obj, n)        the read x reads n off obj
readsMemberOn(x, obj, h)    the read x finds h on obj, listed for a read
                            that readsOverridden has a row for
```

`withoutOverridden` sets h aside when every object the read finds it on
also contains an override, and only when another answer is left. The
objects come from `readsFrom` before `contains` is asked, so it is asked
with the object and the name bound, as the property read step asks it.
Asked with h bound first, it listed every subclass and allocation site
that contains h, and the full mastodon run ran out of memory. The
object matters. A parameter that one caller passes an `Accounts` and
another a plain `Repository` finds `Repository.save` on the plain one
with nothing overriding it, so the read keeps both methods and a caller
that needs one refuses it. Every answer is read through `answersFor`
or one of its siblings in `singleAnswer.ts`, which applies it along
with the placeholder policy, so the callee outcomes, every adapter's
reads and the proof pass behind `suss ask why` give the same answer.
A new policy for picking one answer goes there too.

Ruby looks a method up in the modules a class prepends before the class
itself. So a prepended module is recorded as `prepends` rather than as
`extends`, which would make the class's own method override it. The
module's members reach the class through a `contains` rule of their own,
the ancestry chain follows the prepend, and a prepended module's member
overrides both the class's own member and whatever the class inherits.

Two cases keep both methods. A class with two bases that each write the
method, where Python's method order would pick the first, and a Ruby
class whose included modules both write it.

## What a name has at each read

```ts
let url = base;
if (isTest) {
  url = mock;
}
fetch(url); // base or mock
url = other;
log(url); // other
```

A name written more than once has a different value in different places,
so its reads don't share one key. The code in `name-values/` walks
a body once and says where each read got its value. That is one write, or
a join, which is the point where paths that wrote different values meet.

In TypeScript each read has a key of its own, and an adapter states facts
about the reads that a question gets to. Python and Ruby state the facts
of a whole file at once, so there `ReadsOfNames` gives the reads after
one write, or after one join, the key of the first of them. A read of what
the caller passed has the parameter's key and no fact.

```
binds(fetch's url, join)    mayHold(join, base)
binds(log's url, other)     mayHold(join, mock)
                            writesAllStated(join)
```

A join can lead to another join, so a long body with many branches has
about as many rows as it has writes and branches. Joins that lead to
each other, as the ones of nested loops do, become one, and following
`mayHold` from a join always ends.

Which write a read got its value from depends on the text of its file
alone. Python and Ruby put it in the cache with the file's record, as
`StoredNames`, with each key written without the path. A run after an edit
gives it to `ReadsOfNames`, which then doesn't read the bodies of a file
that didn't change. It still states the facts again, because the value of a
write can depend on another file.

When every write behind a join builds the same thing, the answer is the
last of them. The join still leads to each one, because each builds an
object of its own, and a route added to the first router is served even
when a later line may build another. The walk states `builtAgain` for
the earlier ones, and `earlierBuildsOf` gives them to a reader that
collects what is done to an object.

Some writes give a value the source doesn't write out, such as a loop's
target. Such a write has a key of its own, the target's with a `=` after
it, so that an adapter can say `elementOf` or `entersAs` about it. The
read, or the join, then has `writesUnstated`.

The walk goes through the few statements in `statements.ts` in order,
with one point for each name. `statementsOfBody` makes them from the
function's body, which `src/body/README.md` describes. Syntax that the
body doesn't know may run any part of itself, so nothing written before
it is hidden.

- At the top of a loop a name has a join of what it had before the loop
  and what the end of a round leaves in it.
- A `catch` starts with a join of every value a name had in the `try`,
  since a call anywhere in there may throw. What a `finally` leaves alone
  has the value from the way into it.
- Once a function exists, it can run wherever the body does anything but
  read a name, write one, or make a literal, a list, a record or another
  function. A call, a wait and a getter can run it, and so can an
  operator on an object. It starts with what a name had where the
  function was made and with every write after that. What it writes to a
  name from outside can land at each of those places, so a read lists it
  unless none of them comes between the read and the write before it.
  Threads aren't counted, and neither is a `__del__` that runs because a
  write replaced the last use of an object. A function with a name exists
  from the first statement of its scope that mentions the name, since
  nothing can call it sooner. In Python and Ruby a `try` or a loop isn't
  a scope, and code after it can call a function made in it. Such a
  function exists from where it is written.

A reader that needs the expressions themselves asks `TestedValues` for
one read of a name, and no fact is stated. It also says which tests came
out one way after each value was written:

```python
message = data.get("error")
if not message:
    message = data.get("message")
show(message)   # data.get("error"), where `not message` was false,
                # or data.get("message")
```

Two methods check the walk. `reachingWrites.ts` works out the same
answer with sets of writes, which costs too much to run on a project,
and the tests compare the two on random programs. Python and Ruby are
also checked with random programs in the language itself. A test runs
them, and every value a read got has to be on the walk's list.

The same walk says whether two `if (conn)` in a function are one test.
`TestsOfFile` gives it a single name for everything the first one reads,
with a write wherever that may change, and the two are the same when no
such write comes in between. It only looks at one round of a loop around
both, because a path has the conditions of the last round.

```ts
const isLogin = !config;
if (isLogin) { open(); }
await transaction(async () => { if (isLogin) { close(); } });
```

The walk can't say when the callback runs, so the order doesn't help
here. The two are the same test because `isLogin` has one write and that
comes before both. A variable with a second write, or a field, makes
them two tests.

`linesOfOneArm` says where only one of two arms of a `switch` can run,
which is the innermost loop or function around it.

## What runs before what

```ts
app.use(cors());
app.use("/admin", requireAdmin);
app.get("/admin/users", listUsers);
app.use(rateLimit());
```

`requireAdmin` runs before `listUsers` and can refuse the request.
`rateLimit` is registered later, so it can't. `ORDER_RULES` work out what
runs before a given thing, for anything whose parts run in a known order:
what an app registers, the callbacks of a class, the lines of a function.
These facts describe such a sequence:

```
part(x, s, n)               x is the nth part of the sequence s
opens(x, s, sure)           x runs the sequence s, always, sometimes,
                            or at a time nobody knows. An `if` opens
                            its arms, a loop its round, and a line that
                            makes a function opens that function's body
writtenIn(s, x, sure)       x is the only part that runs s, so whatever
                            is in s got there through x
repeats(s, a)               s can run again with the same a, as a loop's
                            round does for a name declared outside it
unordered(s)                nothing says in which order s runs its parts
skips(r, y)                 y doesn't apply to the run r, as a guard on
                            another path doesn't
```

A question says what it is about. `asksAbout(r, a)` is a run to ask for
and `affects(y, a)` is a part that matters to it, so the rules leave out
every part that has nothing to do with `a`:

```
before(r, y, sure)          y runs before the run r
```

`sure` is `always`, `sometimes`, `earlierRound` or `notKnown`. An
earlier round is kept apart from this one, because a later line of this
round still comes after what the round before did. A function made in one
round may run at any point of a later round, so everything in the round
is `notKnown` for it.

Whether `opens` says always or sometimes matters where a path can leave:

- An arm that returns isn't opened by its `if`, since nothing after the
  `if` runs after that arm. Whatever the arm goes on to opens it: a
  `break` goes on after the loop, and in a `try` the `catch` and the
  `finally` come after what the arm did.
- A block with a label that some path leaves early is opened `sometimes`,
  because that path skips the rest of it.
- An arm that never ends, as a loop that serves for ever, is still opened
  `sometimes`. Nothing comes after it, but a function made earlier can
  run while the arm does.

An app's registrations use the same facts. Each `app.use` and `app.get`
is a part of the app's sequence, and mounting a router opens the
router's sequence. A guard that `affects` requests and comes `before` a
route can refuse it.

The rules use negation, and a question asked on demand can't. A caller
puts the facts of one body in a database of their own, evaluates the
rules there, and copies the rows it asked for. No adapter states these
facts yet. What a name has at a read comes from the walk under "What a
name has at each read", which costs less than these rules do and tells
which writes a later one hides.

## What an instance reads

A class body can assign two kinds of value, and they reach an instance
differently:

```python
class Account(SQLModel):
    TABLE = "accounts"            # shared by every instance
    is_admin: bool = False        # where each construction starts

def admin(account: Account):
    if not account.is_admin:
        ...
```

`TABLE` is one value, and every instance reads it however the instance
was built, so the adapter records it as `holdsProperty` and it is part
of `contains`. `is_admin` is a field default. The library generates a
constructor that fills it from an argument, and that constructor is not
in the run, so the run cannot tell what `account.is_admin` is. The
adapter records it as `declaresDefault`, which `contains` does not read.

`fieldDefault` walks the ancestry of `declaresDefault` the way `contains`
walks `holdsProperty`. A construction contains its class's field
defaults only when `callArgCount` says the call passes no arguments.
Any argument could fill a field, a splat included, and telling which
field an argument fills would need the constructor. A finder's result
is not a construction of this kind, since the library built it
somewhere else. `objectOf` goes from a call to such a construction when
the call hands one back, as `get_settings()` hands back `Settings()`,
because the class it finds for the call doesn't contain the field
defaults.
It starts from `callArgCount`, so a project whose adapter records no
count pays one lookup per returned value and nothing more.

Nothing generates a constructor for a plain class, so every instance
shares an annotated attribute on one, the same way it shares `TABLE`:

```python
class Client:
    base_url: str = "https://api.example.com"

    def fetch(self):
        return httpx.get(self.base_url + "/orders")
```

`contains` reads a `declaresDefault` row when `plainAncestry` says the
class is plain. The adapter says so with `plainClass` for a class
written with no decorator, no keyword and no base but `object`, and
with `extendsOnly` for one written the same way over a single base.
`plainAncestry` follows that base through `comesTo`, so a subclass of
a plain project class is plain too.

A rule cannot say "plain, unless a decorator or a library base
generates the constructor", since the demand rewrite refuses a negated
literal. So the adapter states plainness only where the class
statement shows it, and every other class keeps its annotated
attributes out of `contains`. A dataclass, a pydantic model, a
`NamedTuple` and an attrs class all stay out that way without any pack
declaring them. A class over a library base that generates nothing,
such as `threading.local`, stays out too, so its annotated attributes
go unread.

A field default on a subclass overrides what its base contains under
the same name, as a method does, so `withoutOverridden` sets the base's
value aside when a plain subclass writes its own.

`callArgCount` states how many arguments a call writes. A rule can only
match on a fact that is present, so "passes nothing" needs a fact of its
own, and the count is the plainest one that says it. `callArg` and
`callKeywordArg` list what a call passes and never what it leaves out.

Only the Python adapter records either fact. A TypeScript field
initializer is already a store on the class's constructor, which every
instance reads. A Ruby class body's constants and instance variables
belong to the class and never to one of its instances.

The adapter assigns node ids, and the rules only join on them.

### A class's own members

```ruby
class Request
  def self.http_client   # Request.http_client runs this
  end

  def http_client        # Request.new.http_client runs this
  end
end
```

Ruby and TypeScript let a class and its instances each have a member of
the same name. Both are recorded on the class, which is one object whose
properties are its members, so the name has to tell them apart. An
adapter records the class's own member, a Ruby class method or a
TypeScript static, under `classMemberName(n)`, which is `.http_client`
here. A read the adapter knows is off the class itself spells the name
the same way: a Ruby call on a constant or on `self` in a class method,
and a TypeScript read off a class's own name or off `this` in a static
member. Every other read keeps the plain name, so a read off an instance
finds the instance method and never the class method. The rules join on
the name as they always did, and none of them changed. The Ruby reach
resolver tells the two kinds of call apart the same way, so the walk and
the facts agree.

The ancestry needs nothing new either. A subclass contains its base's
`.http_client` the way it contains the base's `http_client`, and a member
overrides only the member spelled like it. A module that `module_function`
or `extend self` offers on itself records the method under both names.
A Ruby class body's own code runs on the class, but a block in it often
runs on an instance, as a `before_save do` block does, so a call there is
read under both. Ruby's `new` keeps its plain name everywhere, since no
instance has one.

A pack word gives a method name a read can spell either way. A finder runs
on the class, `Account.where(x)`, and on what another finder handed back,
`where(x).first`, so `addPackWords` states `givesBackOne` and
`returnsReceiver` under both spellings. A TypeScript class a library
declares keeps plain names, so a pack that matches one of its statics by
the name the library exports still finds it.

A read through another name for the class is spelled as a class read
too. In Ruby that is a local every write gives a constant, as in
`klass = Report; klass.build`, and in TypeScript a variable every write
gives a class, as in `const Jobs = ReportJob`. The adapter can see those
writes where it spells the read, so no rule is involved. A rule that
looked the class member up for a plain read whose value comes to the
class by value steps alone read 4% to 6% more rows on four projects. A
name that is sometimes the class and sometimes something else keeps the
instance spelling, and a class member read through it is not found.

Python needs none of this. A class there has one namespace, so a read off
the class and a read off an instance find the same members.

### A property written through a name

```python
job = ReportJob()
job.on_failure = page_oncall

def retry():
    return job.on_failure("retry")
```

The adapter records the write as `storesProperty(job, on_failure,
page_oncall, name)`, keyed on the name the write goes through, and a
rule puts it on the object that name refers to:

```
contains(obj, n, held) :- storesProperty(x, n, held, name),
                          refersToObject(x, obj)
```

`contains` is asked with the object and the property bound. The stores
of that property come off an index, and `refersToObject` is then asked
with both ends bound, which walks forward from each name through its
name hops and imports until it reaches the object or runs out. The two
recursive `refersToObject` rules are written with the hop first so that
a check with both ends bound goes that way. With one end bound, the
bound literal goes first whichever way a body is written, so the other
callers of `refersToObject` walk as they did. An allocation site counts
as an object for `refersToObject`, since a construction is what a name
like `job` usually refers to.

The rule this replaced joined through `objectOf(r, obj)`. The demand
rewrite then asked `objectOf` about every key that stored a property of
the name being read, a method's own stores included. That was three
quarters of what a large Rails app's run read before any adapter stated
a store through a name, and once one did, the run ran out of a 12 GB
heap. Rows read with `--no-cache --datalog-profile`, before and after
the forward check:

| Project | Old rule | Forward check |
|---|---|---|
| A large Rails app | 125,496,948 | 30,509,932 |
| A Python service | 42,960,419 | 42,862,990 |
| A small FastAPI app | 467,963 | 469,155 |
| A NestJS server | 1,756,160 | 1,617,052 |
| A React dashboard | 6,700,754 | 6,557,570 |

`refersToObject` follows name hops and imports, and not `instanceOf`. A
parameter annotated as `ReportJob`, or one that callers pass a
`ReportJob`, refers to no one construction, so a write through it stays
off the class, where every instance would read it. The adapters leave a
parameter out in any case.

The last column keeps two keyings apart. A method's store to its own
receiver is keyed on the method, and the method store rule finds it
through the members the class declares. A Python or Ruby name is keyed
on its scope and its text, which is also the key a class body gives a
value it keeps, as in `kept = job`. Without the column, the method store
rule would put everything written through `job` on that class.

A rule cannot tell a read before a write from one after it, so the
adapter decides which writes to state, and it states few. A write is
recorded only when the body that declares the name makes it: a
module-level name written at the top of its module, or a function's own
local written in that function. A write through a name another body
declares is left out, since nothing orders it against a read somewhere
else. That covers a module-level name written inside a function, a
closure's outer variable, and a Ruby block's parameter. Within one body,
the writes to one property settle the way writes to a reassigned name
do, through `writesRunInOrder` and `valueLeftByWrites`. They have to be
statements of the body's own list, and nothing in the body may read the
property through the same name before the last of them. When they do
not settle, nothing is recorded, so `print(job.retries)` followed by
`job.retries = 3` leaves the property unwritten.

Some reads still see a write they should not:

- A write lands on the object for every reader, so a read in another
  body that runs first still sees it. `job.run()` followed by
  `job.on_failure = handler` gives `run` the handler.
- A read through a second name, `alias = job` then `alias.retries`, is
  not a read of the property as far as the adapter can tell.
- A function that copies a module-level object into a local, `local =
  job` then `local.retries = 3`, puts the write on the module-level
  object for every reader.
- In TypeScript, a write through a name imported from another file is
  seen once that file has been read, as a parameter's callers are.

A write through a parameter or through a property read,
`self.client.timeout = 5`, is not followed at all. Neither is a write
to a library's object, `client = httpx.Client()` then
`client.base_url = ...`, since a class no node in the run declares
makes no allocation site.

## One relation of steps

Every construct's hops go into one relation:

```
nameHop(x, y)               the name x has the value y without running
                            anything: its declaration, its last write,
                            one of several writes, or a fallback branch
hop(x, y, kind)             following x leads to y in one hop
stepsTo(x, y, kind)         every hop, stated again, plus the two a
                            receiver context replaces
reaches(x, z, kind)         the closure of those steps
reachesUnder(x, c, z, c2, kind)   the same closure under one site
```

Each hop is written twice, once as a `hop` and once as a `stepsTo`,
instead of one being derived from the other. A demand for `stepsTo` is
one of the largest relations a run derives, and deriving all of it
through `hop` would copy every row. The name steps are the exception.
Every chain that follows a name reads `nameHop`, and so do the `hop`
and `stepsTo` rules for a value step. Rows read went down on all four
projects measured when the name steps moved to `nameHop`, because the
chains stopped listing the hops one by one.

A value step goes to the value x is written as: a name to its
declaration, an import to what the module exports, a member read off a
whole-module import to what the module exports under that name, a
parameter to what a call passes it, a property read to what the object
contains under that name, a construction to the class, a transparent
wrapper to the argument it wraps. A result step goes the other way,
from a call to what the function it invokes returns. A walk counts as a
result walk once it has run a call anywhere along it, which keeps a
factory call out of the results that stop at a value.

A hop that only one language has is written as a step too. JavaScript's
`.bind` and Ruby's `Const.new` are one rule each, and every question
below uses them with no change.

The value of a fallback expression (`a || b`, `a ?? b`, Python's and
Ruby's `a or b`) is one of its branches, so each branch is a value step.
No other rule is involved. An adapter records a fallback by its branches
alone. Recorded as a written value as well, the fallback would be one
more answer to `isWrittenAs` beside its branches. Ruby's `x ||= y` needs
no fallback of its own, because the adapter already records it as a
write of `y` to `x`. A Ruby side that calls `raise` or `fail` hands back
no value, so `find(id) || raise(NotFound)` has one branch. When a branch is something no static reader can
settle, such as a global cache or a parameter, that branch derives
nothing. The branch that does resolve is then the only claim the source
makes. The usual client singleton, `global.prisma || new PrismaClient()`,
works this way: the global read makes no claim, so the construction is
the answer. When both branches resolve to different things, both
derive, and the caller's single-answer policy refuses the pair. Every
other chain with two candidates gets the same refusal, since the value
could be either one.

A value is read the same way. `os.environ.get("API_PREFIX") or "/api"`
is written as two expressions, the call and the literal, and a reader
that wants one expression gets none. `fallbackBehind(x, f)` lists the
fallbacks a value passes on the way, including through a call to a
function that returns one. When every expression a value is written as
came through one fallback, `writtenValueOf` returns the fallback, and
the value evaluator reads it with its own `or`. A branch the evaluator
cannot read makes no claim, so the example reads as `/api`, and two
branches it can read are joined. A caller that wants each expression
asks `writtenValuesOf`, which still lists both branches.
`writtenValueUnder` reads a value under one allocation site the same
way, through `fallbackBehindUnder`, so `self.base = base or "/api"`
means the same thing whether the read has a site or not.

Every question is this one closure with its own stopping condition.
Adding a construct means adding one step, and every question picks it
up. Adding a question means writing a stopping condition, with no new
steps.

### Under one allocation site

`reachesUnder` has two more columns: the site the walk started under,
and the site that whatever it arrived at is read under. A context is an
allocation site or the constant `none`. Three hops differ from the
context-free ones:

- The receiver under a site is that site, so a field read inside a
  method is the field of the construction the question named.
- A property read goes on under the site the object was made at. That
  is the object's own site, which can differ from the one the question
  named.
- A parameter goes on at the arguments of the calls that run its
  function under that site. `entersUnder` lists those calls. A
  construction runs its constructor under the site it makes. A method
  call runs under the site its receiver is. A call written as a plain
  name runs under the site the body around it has. Every other call
  runs with no site, which takes every caller the way `argument` does.

For a method call, `methodCallUnder` puts the call, the property read
that gives the method's name, and the sites the call is made under into
one relation, and the rule joins it before the receiver. The rewrite
joins the literal with the most bound columns first. Written as
separate literals, the receiver walk wins that count and asks about the
receiver under every site in the project. Answering that derives every
allocation site, which walks the callee of every call. On a large Rails
app one such question read 16 million rows, and joined this way it
reads under half a million.

`callsNamed` is the half of `callsFunction` that finds a callee through
a name it binds to, or by the function's own key, which a read of a
local has when the local never has another value. The other half finds it through a property read off
a receiver. Both halves produce `callsFunction` rows, so nothing
context-free changes, and `entersUnder` reads the name-bound half by
itself. A call written as a name runs with whatever receiver the body
around it has, so a walk can follow it without leaving the site.

`callUnder` gives the site a call is made under. For a call in a method
or constructor, that is the class the method belongs to. For a call in
a plain function, it is the site that function was entered under, so a
chain of plain functions called from one method keeps the site.
`callUnder` is recursive through `entersUnder` and positive, which the
demand rewrite allows. `makesCall` says which body a call is written
in. Joining `bodyCalls` against `call` would give the same answer in
TypeScript, which keys each callee on its own node, but Python and
Ruby key a callee written as a bare name on that name. Every call of
`url(...)` in a file would then count as made in every body that calls
`url`, and a literal one function passes would show up under a site
that never made the call. `callOutsideMethod` is the fact an adapter
records for a call written at module level, in a plain function, in a
class body, or in a static method. It is a fact instead of a negation
because the rewrite refuses negation.

The context covers one level of receiver and no more. Where a call is
made outside every method body the site is lost, and the walk takes
every caller. Conditions are not evaluated either, so
`env === "prod" ? a : b` gives both branches.

`askResolutionUnder` asks the question, and `isWrittenAsUnder`,
`comesToUnder` and `objectOfUnder` read the answers. `objectOfUnder`
returns a site, because a context is a site, and `objectOf` does not.

The three questions are part of the same program as all the others, so
a language has one program. A run that never mentions a context pays
nothing for the second closure, since the engine only runs a rule when
one of the relations it reads has new rows. Two programs over one
database would each derive the same rows, because a program knows
nothing about what the other one derived.

The closure is written with the walk so far first and the next hop after
it: `reaches(x, z) <- reaches(x, y), stepsTo(y, z)`. The order matters
under demand. Every question here asks about one value. With the walk
first, the demand stays on that value, and each round extends the walks
it already has by one hop. Written hop first,
`reaches(x, z) <- stepsTo(x, y), reaches(y, z)`, a question about `x`
becomes a question about every `y` a hop leads to. The closure is then
derived from every value the walk passes through, and each new walk is
joined back against every hop that lands on its start. On the
TypeScript adapter's own sources, the closure took two seconds with the
hop first and takes forty milliseconds with the walk first.

## What comes out

```
comesTo(x, z)               following x arrives at the value z
resolves(x, z)              comesTo narrowed to functions
givesBack(x, z)             following x arrives at a call that returns z
givesBackUnwrapped(x, z)    givesBack, where the call returned unwraps z
isWrittenAs(x, z)           x is written as the expression z
fallbackBehind(x, f)        following x to what it is written as passes
                            the fallback f
comesFrom(x, m, n)          following x arrives at m's export n
callsInto(f, m, n)          calling f ends up calling m's n
passesArgument(r, p, a)     the call r writes a at the parameter p
returnsCall(f, c)           running f hands back the expression c
returnsCopyOf(f, c, o)      running f hands back the object o, written
                            with a spread of what c produced
```

`resolves` is the question most callers ask. `comesTo` is the one
underneath it, and it can return an object, because a chain has to pass
through objects for `routes.list` to reach whatever `list` contains.

`givesBack` follows function application in the other direction.
`comesTo` finds what a value comes down to, and it stops at a call on
purpose. A factory call is usually the wrapper itself, so resolving it
to the function it returned would contradict the unwrapping answer. On
its own, though, `comesTo` gives no way to ask what a call returned, and
when a factory builds a dependency, that is the question that matters.
`givesBack` answers it over the same steps and with the same stopping
condition, for the walks that ran a call.

The two directions run together without interfering, because they are
different questions about the same call. `const dao = makeDao()` comes
to nothing and gives back the class `makeDao` constructed. So
`dao.findByCustomer` finds the method that class declares, while
`withAuth(handler)` still comes to `handler`.

The two directions do meet one hop further out. `const useOrders = (c)
=> asyncHandler(async (req) => ...)` returns a call to a wrapper, and
once a walk has run `useOrders("orders")`, the step into
`asyncHandler(...)` and the unwrapping step to the async arrow both
count as result walks. So `givesBack` comes back with two functions:
the closure `asyncHandler` builds around its argument, and the argument
itself. `givesBackUnwrapped` is the second one alone. It asks `comesTo`
of each call the result walk arrives at, which stops at the unwrapped
argument and never runs the wrapper. A caller asks it after `comesTo`
and before `givesBack`.

Stating the preference as a negation, a call result that fires only
when the callee does not unwrap, would put `unwraps` under a negation
inside the recursion that derives it, which the demand rewrite refuses.
Writing the same rule with `comesTo` as its head, so the preference
`comesTo` already has over `givesBack` would cover it, breaks a
factory that hands off to another factory. `createEvent(config, body)`
returns `makeBatch(config, parse, body)`, and `makeBatch` unwraps both
`parse` and `body`. `comesTo` of the outer call already settles on
`body` through `flowsToParam`. Crossing the result step as well adds
the `parse` callback, and the value then comes to two functions and
resolves to nothing. Kept as its own relation, the new answer is asked
only once `comesTo` has declined.

`isWrittenAs` follows the same names to the expression a value is
written as, whatever kind of expression that is. A GraphQL document is
neither a function nor an object, so `comesTo` never reaches one.

`comesFrom` handles the case `comesTo` cannot. Every `comesTo` chain
ends at something written out in the source suss is reading. A name for
a library's own function has nowhere to end, because the library's body
is not in that source. `comesFrom` walks the same steps but stops at the
import, and returns the module and the name that module exports.

`passesArgument` is the only question that keeps track of the call it
went through. `comesTo` merges call sites: a function called from two
places has two values for its parameter, and a caller that wants one
value gets nothing. `passesArgument` returns which call wrote which
argument there, as the calling code wrote it, and leaves reading it to
the code asking, which knows what kind of value to expect. A parameter
given a GraphQL document still gets an answer that way, where settling
the argument through `comesTo` would get none.

It goes through `callsFunction`, which starts from the function and
finds the calls that reach it. A function written as
`const f = (x) => ...` comes in two pieces: the name is the
declaration, and the parameters belong to the arrow function the
declaration is bound to. `callsFunction` therefore follows one `binds`
hop out of whatever a call arrives at, so a function reached through its
name is the same function as one reached directly.

A callee that a factory returned needs one more rule.
`const requireEnv = makeReader(env)` binds the name to a call, with no
function at all, so one rule joins the two:
`callsFunction(r, f) :- returnsValue(g, f), callsFunction(r0, g), callsNamed(r, r0)`.
The rule starts from the factory's own call, which `callsFunction` has
already settled, so nothing new starts from the call made through the
name. A second rule covers the same function called straight off the
factory's call, `register("created")(handler)`, with no name between.

A call in test code fills a parameter only of a function in test code.
A test calls production code with stand-ins. Without the rule, a
keyboard handler whose only caller is its test would call the test's
stubs, and one with a production caller as well would have two values
and call neither. A test calling its own helper still fills the
helper's parameter.

Three kinds of rule fill a parameter from a call: `passesArgument`,
the argument hops under a context, and the `.then` hop. Each is
written once and stated twice. One copy requires
`callOutsideTests` of the call, and the other requires
`functionInTests` of the function. Saying it in one rule would take a
negation, which the demand rewrite refuses.

`isTestFile` decides which files are test code from their paths, as it
does for pairing. The adapter measures each path from the top of every
project the file is in: the run's root, and each directory between it
and the file with a manifest of its own, so `test/app.js` and
`packages/api/test/app.js` are both test code in a run over a
repository. A helper module that only tests import still counts
as production code when its name matches none of the patterns. Its
importers say too little to go on: a Ruby project requires few of its
files by name, and a library's entry file is often imported by nothing
but its tests.

`returnsCall` asks `isWrittenAs` about what a function returns. A caller
uses it to tell a wrapper that returns the library's call directly from
one that returns something of its own. A result assigned to a name
first and then returned gives the same answer. A call whose own callee
the rules cannot follow does not count.

`returnsCopyOf` covers a function that returns `{ ...result, data }`
instead of `result`. The rules say only that the object spreads the
call's result. Whether the copy keeps the members a caller reads
depends on the library: a spread copies the members of a plain object,
and none of the getters on a class, such as a fetch `Response`'s `ok`
and `status`. So the caller of the store checks what its pack says
about the result before it counts the copy as the result.

`callsInto` combines that with the calls a function makes. A project
can write its own decorator that calls `Resolver()` and apply that
decorator to its classes. Each of those classes is a resolver, even
though `Resolver` appears nowhere on it. Several answers for one
function are expected, because a wrapper that combines two library
decorators applies both, so a caller checks whether the one it cares
about is among them.

Following those calls is what makes asking where a name came from
expensive. `callsInto` walks every call the function makes, then every
call those functions make. `wantedOrigin` derives
it for the TypeScript store, which reads which library a project's own
decorator calls into. A reader that wants only where the name came from
and what it comes to asks `wantedNameOrigin`, which gives the same
`wantedComesFrom` and `wantedComesTo` answers and leaves `callsInto` out.
The Python adapter's `originsOf` asks it.

Two relations are for the rules' own use, and callers do not read them:

```
objectOf(x, obj)            x is the object literal obj
invokes(r, f)               the call r runs the function f
```

A walk reaches an object in two ways: through a name, or as what a
factory call returns. `objectOf` covers both, so `routes.list` and
`make(body).handle` go through the same rule. The two directions meet
here, because a factory call gets an `objectOf` answer without getting a
`comesTo` answer.

`invokes` is the callee half of `givesBack`. It is a separate relation
so that a callee that is itself a call, as in `daoBuilder()()`, needs
one rule instead of a copy of every other rule. It differs from
`callsFunction`, which starts from the function, because a caller
asking for call sites already has the function.

One relation follows a chain of calls outward from the call it starts at:

```
chainedCall(r, r2, m)       r2 calls the method m on what r returns, or
                            on what a call chained on r returns, as
                            db.update(t).set(v).where(c) reaches .set
                            and .where from db.update(t). The ops in
                            @suss/recognize/ops take its first rule one
                            hop at a time, and no rule reads it
```

A query builder takes its table from the first call and its columns
from a call further out, so a reader starts at the first call and asks
for the call to `where` or `values` however far out it is. The chain is
the one-hop `call` and `readsProperty` facts every adapter already
states, so the closure needs no bound and no adapter walks it.

## Where a value goes

```ts
function buildTestApp() {
  const testApp = express();
  testApp.use("/t", ordersRouter);   // testApp is never handed anywhere
}
```

Once `buildTestApp` returns, nothing refers to `testApp`, so no request
can reach `/t`. A router reader asks whether an app its own function
builds leaves that function before it records a mount on it. The rules
work that out from the facts about each read of the value:

```
passedOn(x)                 a read hands x on: it is returned, yielded,
                            passed to a call by position or keyword,
                            given to another name (binds, endsHolding,
                            mayHold), held by an object or stored on one
                            (holdsProperty, storesProperty of any kind),
                            stored under a key (holdsUnderKey), used as
                            a key (readsKeyed), entered (entersValue,
                            entersAs), made a parameter's default, or
                            made a branch of a fallback or a
                            conditional. A property or an entry read off
                            x that is itself passed on counts as well,
                            and so does the result of a method called
                            on x, since it can be x itself
wantedPassedOn(x)           passedOn for a key asked about with
                            wantedUses, or a call of x itself
wantedCalledMethod(x, n)    the method n is called on x, as in x.n()
```

A caller asks with `wantedUses(x)` and reads what the rules derived
with `readUses`. The rules cannot say that no read passes x on, since the
demand rewrite refuses negation, so the caller treats a missing row as
the value staying put. A read with no fact behind it looks the same as
no read at all. Each spelling that hands a value on needs a fact
before this question can see it, which is why the list above is long.

A method call gets a relation of its own because the rules cannot tell
what one does. `testApp.use("/t", router)` is the mount
the reader is deciding about, while `app.listen(3000)` serves the app
from inside the function that built it. The pack knows which methods
only register routes and mounts, so `staysInItsFunction` takes those
from the caller and treats any other method as one that may serve.
Calling the value itself counts as passing it on, since an app can be
a function that a handler calls with the request.

A property read off the value is passed on only when that property is:
`serve({ fetch: app.fetch })` passes the app on, and `app.use(...)`
as a statement, which calls the property at once and drops the
result, does not.

Python and TypeScript ask this question before recording a mount on
an app or a route registered on one, since no request reaches either
once the app is dropped. Ruby states the same facts, but no Ruby
reader records a route or a mount on a local: Rails draws both on a
constant's route set, and a controller or GraphQL field is read off
its class, so no function can drop them.

A method's result counts because it can carry what was registered.
`s.router(contract, handlers)` returns the router that serves the
handlers, and Express's `app.use(...)` returns `app` itself, so
`return app.use(mw)` hands the app on.

Python and Ruby key every read of a name on the name, so a caller asks
about that one key. TypeScript keys each reference apart and joins it
to its declaration with `binds`, and the declaration is the second
column of every such row. Asked about the declaration, `binds` would
say the value is always handed to another name, so the TypeScript
adapter asks about each reference instead.

No existing relation says this. The value walk steps from a read back
to what the read is written as, and `stepsTo` has no step for a call
to a library function, a write through a parameter, a `yield` or a
`with`, so reading the steps backwards misses exactly the spellings
that matter here.

## Where an app goes

```python
app = FastAPI()
app.include_router(orders)
app.frontend("/", directory="site")   # a method the pack does not read
Exporter().expose(app)                # a library call handed the app
add_health(app)                       # the project's own function
```

A missing-route check trusts the route table only when nothing else
can add a route to the app. The first two calls after the construction
are ones the pack reads. The `frontend` method and the library call
may each serve any path, and the project's own function adds routes
that suss reads. A served-beside reader asks these rules where the app
goes from its construction, and the answer says which call each read
of it meets:

```
heldBy(x, y)                     the value built at x is held at y: x
                                 itself, a name written with it, the
                                 name another module imports it under
                                 or a read of it off that module, the
                                 parameter a project function takes it
                                 as, a call to a project function that
                                 returns it, a call to a method of its
                                 own listed in returnsReceiver, an
                                 expression that gives it in one branch,
                                 custom || app or inner ? inner : app,
                                 or a read of it off an object it is
                                 written into, wherever that object goes.
                                 The same goes for a parameter x and the
                                 value that comes in there
wantedHeldAt(x, y)               each of those places
wantedHeldCall(x, c, n)          the method n is called on it at c
wantedHeldKeyedCall(x, c)        a method is called on it at c, under a
                                 key the source doesn't write out, as in
                                 app[method](path, handler)
wantedHeldArgument(x, c)         it is passed to the call c
wantedHeldInto(x, c)             c is one of those, and goes to a project
                                 function whose parameter takes it
wantedHeldStored(x, o)           it is held by the object o, stored on
                                 it, or stored under a key of it
wantedHeldPartCall(x, c, n)      a method is called on its member n at c
wantedHeldPartArgument(x, c, r, n)  its member n, read at r, is passed
                                 to the call c
wantedHeldPartPassed(x, r, n)    its member n, read at r, is passed on
                                 in any way `passedOn` counts
```

A caller asks with `wantedHolders(x)` and reads the answer with
`heldUsesOf`. The rules follow the app only through the project's own
code, since a call whose function is in the run is one suss reads. The
reader decides what each call means: a method the pack reads or lists
as unable to serve, a library call the pack lists as one that runs the
app as it is, or anything else, which may serve any path.

`heldBy` finds the function a call goes to from the function's side, so
it misses `mountPages(app)` after `const { mountPages } =
require("./pages")`. A reader that looks for writes to an object asks
`arrivalsAt` about those calls as well, and goes on from the parameter
that surely gets the object. A reader of routes must not. Route
discovery asks a function who calls it and doesn't find that call
either, so the routes in there aren't listed. The call has to stay in
the list of what wasn't read, or a request to one of them would be
reported as going nowhere.

Python and TypeScript ask this question. TypeScript reads the facts of
every file a registering pack applies to before discovery starts, so
the answer covers the files that import the app or the framework; a
project function in a file that imports neither is not followed, and a
call into it counts as one suss does not read. Rails builds no app
object, so Ruby has nothing to ask it about.

## A read of the environment

A service that reads its configuration through one helper writes no
variable name at the read:

```ts
function makeReader(env: NodeJS.ProcessEnv) {
  return (name: string) => env[name];
}
const requireEnv = makeReader(process.env);
const table = requireEnv("TABLE_NAME");
```

When an adapter emits facts, it cannot tell that `env[name]` reads the
environment. It records the two things it can see: `readsKeyed` for a
read off any container, and `environmentObject` for the expression that
spells `process.env`. `runtimeValue(w, o)` walks outward from the
object, through the names declared as it and the parameters that
callers pass it to, however many calls deep. A parameter whose default
is the environment counts too, because a caller that passes nothing
leaves the default in place. The adapter records that default as
`paramDefault(p, d)`. `environmentRead` joins the walk to a keyed read,
and `wantedEnvKey` lists each of those reads with its key. What the key
is worth for each caller is a question for the evaluator, and "What a
call passes" says how the callers are found.

`wantedEnvObject` seeds the question from the environment object. A
project writes that object in a handful of places, while the read a
helper makes can be anywhere, somewhere no scan of the source would
look. Starting from the object, every join runs in the direction it was
built for: `refersToObject` from the object, and `passesArgument` from
the argument through `callArg`.

A caller that already has one expression asks in the other direction.
`wantedEnvironmentValue(o, w)` binds the expression and leaves the
object free, so a pack looking at `cleanEnv(source, schema)` can ask
about `source` alone. For that adornment the demand rewrite reverses
every join. The walk runs from the argument to the parameter it refers
to, out to that parameter's callers, and on until it reaches an
`environmentObject` or runs out of callers. The TypeScript store
exposes this question as `isEnvironmentValue`, and Python and Ruby ask
it through `environmentsReaching`.

An output stream is followed the same way. A helper that takes the
stream it writes to, `function say(out, line) { out.write(line) }`,
writes to whatever its callers pass. The adapter records
`streamObject(w)` where the source spells `process.stdout` or
`process.stderr`, `sys.stdout` or `sys.stderr` in Python, and
`$stdout`, `STDOUT`, `$stderr` or `STDERR` in Ruby. A spelling that is
only the receiver of a call, `sys.stdout.write(x)`, hands the stream to
nobody and is left out. `runtimeObject` is either of the two seeds, or
a parameter with a `handedIn` row, so `runtimeValue` follows all three
kinds of object with the same three rules.
`wantedStreamObject` seeds the question from every stream spelling, and
`wantedStreamValue` hands back every expression a stream reaches. The
store asks it once per run and keeps the answer, so a recognizer at
`out.write(...)` looks the receiver up in that answer instead of asking
a question per call. Python and Ruby ask the same question the first
time a declared stream write looks a receiver up. Their own stream
readers still spell the stream at the call.

A parameter the platform fills is followed the same way.
`wantedHandedObject` seeds the question from every parameter with a
`handedIn` row, `wantedHandedValue` hands back every expression one
reaches, and `wantedHandedPassingCall` lists the calls that hand one on,
whose callees the TypeScript store reads before it asks again. Python
and Ruby state a file's facts before they ask, so that one question
covers a read anywhere. The TypeScript store states a local's facts
only when something reads it, so it asks `wantedHandedName(o, n)` from
the one expression, the way `wantedEnvironmentValue` is asked, and
takes a parameter's answer from the forward question, which it asks
again whenever a claim has stated another parameter. A read chain off
`handedIn(name)` then reads `settings.X` in a helper the trigger passes
its bindings to, and `e.X` after `const e = env`.

`wantedEnvValue` is the same answer for the environment, from the
`wantedEnvObject` seed the TypeScript store already asks once per run.
A read chain at `env.PORT` looks `env` up in it, as written or as the
parameter or declaration it refers to, so a function that defaults a
parameter to `process.env`, or is handed it, reads `PORT` off the
environment. Python and Ruby derive it with the rest of the
environment question and nothing reads it there yet.

## Which returns become the exit code

A command often returns its exit code up a chain of functions and
hands it to the process in one place:

```ts
// bin.ts
runCli(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
});

// run.ts
export async function runCli(args: string[]): Promise<number> {
  return await dispatch(args);
}
```

The adapter records `exitCodeWrite(x)` for the value assigned to
`process.exitCode`, and `exitCall(r)` for a call a pack's exit terminal
matches, whose first argument is the code. The store seeds
`wantedExitSink` with each of those values, and `wantedExitCodeFrom(x, f)`
lists every function that a call at the value, or one reached from it,
invokes. The walk is `reaches`, so nothing about it is new except one
hop. `.then`'s first callback is handed what the promise it was chained
on settles to, so its first parameter steps to the receiver of `.then`,
written as `hop` and given its `stepsTo` twin like every other hop.
From `code` the walk goes through that step to the `runCli(...)` call,
through the call-result step to what `runCli` returns, and on through
`dispatch` to each command it returns the code of. A ternary is not a
step, so the test in `failed ? 1 : 0` never reaches a call and the
function computing `failed` is not one of them.

The question starts from a parameter on purpose. Everything the walk
passes after that is a return or a call, and the seed is a handful of
values in the few files that write the exit code.

A call that takes its function out of a table runs one of the table's
functions, and the walk follows it through `dispatchesTo`, described
next. `reaches` takes no step through such a call, so the question
starts again from what each of those functions returns: `exitStart`
gets a row for each return, and `exitReached` runs `reaches` from it.
A command that hands its code on to another function is followed the
same way it would be if `dispatch` called it by name.

## A call that takes its function from a table

```ts
const COMMANDS: Record<string, (args: string[]) => Promise<number>> = {
  init: runInit,
  check: runCheck,
};

const run = COMMANDS[command];
return await withCacheDir(cacheDir, () => run(rest));
```

The call `run(rest)` runs `runInit` or `runCheck`, and the source does
not say which. Python writes the same thing as a dict of functions or
`getattr(self, kind)()`, and Ruby as a hash of lambdas or `send(kind)`.
`dispatchesTo(r, f)` lists every function the call `r` may run.

The adapter states the read the call takes its function from. A read
whose key nothing narrows is `choosesEntry(site, o)`, and it can come
back with any entry of `o`. A read whose key the source narrows is
`choosesNamedEntry(site, o, n)`, one row per name: a TypeScript key
typed as `"init" | "check"`, or a symbol written out in Ruby's
`send(:init)`. Python's and Ruby's `readsEntry`, a key written out in
the source, narrows a read the same way. A rule cannot say "any entry,
unless the key is narrowed", since the demand rewrite refuses negation,
so the adapter states one fact or the other and never both.

`entryAt(site, held)` is what the read can come back with: an entry
under a name the read allows, or a value written into the container
under a key the program computes. That second kind is a registry. A
`register(name, handler)` function that does `REGISTRY[name] = handler`
is stated as `holdsUnderKey(REGISTRY, handler)`, and the argument step
takes `handler` to every function the callers of `register` pass. The
same goes for a map filled through `set`, which the TypeScript adapter
states as `collectionValue` for the `new Map()` and `holdsUnderKey` for
each `set`. A write under a computed key could be under any name, so a
read narrowed to one name still finds it.

A subscript does not mean the same thing in every language. In
JavaScript `Services[kind]` reads a static off the class, which is a
property like any other. In Python and Ruby it calls the class's own
`__getitem__` or `[]` method. When that method comes from a library,
it hands back what the library has registered, never a method the
class declares:

```ruby
class Services
  extend Dry::Core::Container::Mixin

  def self.registered = keys
end

Services["mailer.#{kind}"].call(message)
```

So the Python and Ruby adapters state a subscript, a dict's `get` and a
hash's `fetch` as `choosesWrittenEntry(site, o)`. It takes an entry the
container is written with, which `writtenEntryAt` lists, or one a
subscript put there under a computed key. A hash, a dict or a list
written out has entries of that kind, and a class or an instance
doesn't, so `MAP[kind]` still finds the functions in `MAP = { ... }`
and `Services[kind]` never finds a method. A key written out,
`readsEntry`, takes the entry under its name the same way.
`getattr(o, k)` and `send(k)` stay `choosesEntry`, since they do pick
a member.

A Python registry is often filled by a decorator, `@register("created")`
over `def on_created`. The Python adapter states each decorator as the
call it is, `register("created")(on_created)`, with `call` and
`callArg` keyed on the decorator, so the function reaches the
decorator's parameter by the argument step like any other argument.

The functions are kept out of `stepsTo`. A step there would make every
entry of a table the value of `T[k]`, and every value question would
then read a table lookup as all of its entries at once: a status read
out of a table would be every status in it. So `dispatchesTo` is its
own relation, and only the questions about calls read it: the exit code
above, and `wantedDispatch`, which a walk asks about a call it could not
follow.

A key the source writes in part, `send("complete_#{step}")`, narrows
the read to the members whose name starts with `complete_`. A rule
cannot compare strings, so `wantedDispatchLikeEntry` lists every entry
of such a read with its name, and `dispatchOutcomes` keeps the ones that
match. Those entries stay out of `dispatchesTo`, so the exit-code
question does not follow a call of that kind.

Whether the call runs exactly one function is a count, which a rule
cannot make. `dispatchOutcomes` makes it: the call runs one function
when every read it goes through is narrowed to the same single name,
the entry there is one function, and no write under a computed key
could be the one instead. A call that reaches the read through a
branch of `c ? T["a"] : other` never counts, since `other` may be any
function. Every other call may run any of the functions listed. A walk records those as `possibleSummaries` on the call's
effect, beside the `summary` a call it can follow gets, so a reader can
tell "calls" from "may call". A check that needs certainty, such as
whether a test covers a scenario, counts only the calls with a
`summary`, and lists a test that reaches its subject only through a
possible call as unchecked.

An entry that is a lambda has no summary. `wantedDispatchThrough`
lists what each function the call may run calls in its own body, so an
adapter can step past a lambda to the functions it calls.

## A method that runs on a subclass

```ruby
class BaseService
  def self.call(...) = new(...).call
end

class Invoices::CreateService < BaseService
  def call = Invoice.create!(amount: @amount)
end

Invoices::CreateService.call(amount: 10)
```

`call` is written once, in `BaseService`, and runs with whichever class
the caller sent it to as `self`. Here `new` makes an
`Invoices::CreateService`, so the `.call` on it runs
`Invoices::CreateService#call`. Python's `cls(**kwargs)` in a
classmethod and TypeScript's `new this(args)` in a static method work
the same way. So does an inherited instance method that calls
`self.run`, which runs the subclass's `run` when the subclass has one.

The rules cannot know the class, since one body serves every caller.
They say which values come from the method's own receiver, and the walk
that followed the call puts the caller's class in their place. The Ruby
and Python adapters state `selfReceiver(f, s, form)` for each method,
and the rules derive:

```
selfBehind(x, s, form)      x is the receiver s, a name for it, or one
                            made from it: the class when form is class,
                            one of it when form is instance. Calling the
                            class makes one, and Ruby adds its own `new`
                            and `self.class`
selfResult(r, o, form)      the call r was sent to o, and the method it
                            ran returns its own receiver in this form,
                            as `def self.build(x) = new(x)` does
```

Asking `wanted` about a key fills both, as `wantedSelfBehind` and
`wantedSelfResult`. Only name hops lead to a receiver. A receiver
passed into another method is that method's parameter, and the walk
there has no subclass to put in its place.

A walk that follows `Invoices::CreateService.call` scans `call`'s body
once for that class, as a variant of the method. A call in the variant
whose receiver `selfBehind` says is the method's own receiver is looked
up on the subclass. The Python walk asks for the member through
`wantedMembers(cls)`, which lists what `contains` gives the class and
which of those a nearer member overrides, and `memberOf` picks the one
left. Ruby looks the method up in its own ancestry walk. The TypeScript
walk reads its receivers off the syntax (`this`, `new this(...)`, and a
`const` given one of those) and asks the type checker for the member,
since its walk settles every other call through the checker too.

Most variants do what the method does on its own class, since most
inherited methods never call back into the subclass. The walk scans the
method on its own class too, and a variant gets a summary of its own
only when one of its calls goes somewhere else, or when it calls a
variant that does. `keptVariants` works that out. Every other variant's
callers link to the summary of the method on its own class. A variant's
summary keeps the method's location and sets `receiverClass`, and the
call placed on it says the same class, so the link step can tell the
summaries at one place apart.

### A call the rules make with no subclass in hand

The rules also say what a call on the method's own receiver can run
when nobody says which class it runs on: the member the class itself
has, and each member a class descending from it declares under the
same name. That is what lets `this.configure()` in a base class's
`start` lead to the `app.use` call in a subclass's `configure`, as
`callsLeadingTo` follows a route's registration out to the code that
runs it, and what lets an argument the call passes reach each
override's parameter. The rules derive:

```
receiverClass(s, c)         s is a method's own receiver and c the
                            class it is one of, or is
childDeclares(b, n, m)      a class extending b declares m under the
                            name n, walked forward from each class
                            declaring n
overriddenIn(c, n, m)       a class descending from c declares m under
                            the name n
overridingMember(x, m)      x reads n off a method's own receiver, and
                            m overrides it. Only a `callsFunction` rule
                            reads it
```

Only a `dispatchedName` counts, so TypeScript's `#name` and Python's
`__name` stay with the class that writes them. A call on `super` never
reads off the receiver, so it is left alone too. The call runs the
class's own member as well, so `callsFunction` gives it every one of
them.

A value read off the receiver stays the class's own member. Sending it
to every subclass's member as well made a whole run on a large Rails
app 5 to 10% slower, since nearly every value step would ask about
overrides, and a walk that knows the subclass already reads the
subclass's member.

`overridingMember` is asked from the call, when a rule asks what a call
runs, and from the member, when `callsLeadingTo` walks back from an
override to the calls that run it. The demand rewrite orders a body by
how many columns each literal has bound, and keeps written order
between equals. So the read is written last: asked from the member,
the walk then reaches the class and the receiver before it reads
anything by name, and asked from the call, it binds the name off the
read first and goes through the class from there. `childDeclares` is
asked by name, so one evaluation reads the classes declaring a name
once for every class it asks about.

A walk that knows the subclass a method runs on knows which of those
members runs. When the receiver of a call is itself a call on `self`,
as `ledger` is in `ledger.post!`, the Ruby and Python walks look
`ledger` up on that subclass and ask `returnedOutcome` about the one
method they find.

## A call through an interface

```go
type Repo interface {
	Find(id int) (*Item, error)
}

type pgRepo struct{ db *sql.DB }

func (r *pgRepo) Find(id int) (*Item, error) { ... }

type Server struct{ repo Repo }

func (s *Server) show(id int) { s.repo.Find(id) }
```

`s.repo` is declared as a `Repo`, so the read `s.repo.Find` finds the
interface's method, which has no body. When exactly one type in the
run implements `Repo` outside test code, the read also steps to that
type's member, and the call runs `pgRepo.Find`. With more than one, the
read comes to none of them, and the outcome says how many types
implement the interface. Working out what a run reaches is the one
question that follows several, under "When a value may be one of several
types". A Rust call through `&dyn Store`, or a `Box` or `Arc` of one,
reads the same way.

Which types implement an interface is a count, which a rule cannot
make. `stateImplementations` works it out once a run, after every fact
is stated and before the first question, and states
`soleImplementation(i, n, t)` for each method of an interface with one.
The rules take a read off such an interface on to `t`'s member, through
`contains`, so the type's own method hides one it would promote, as a
read off the type itself does. A Rust trait method with a default body
is a member of the trait too. When the implementation writes its own
method of that name, `readsOverridden` sets the trait's aside, and when
it does not, the call runs the default.

A type implements an interface in one of two ways:

- It extends the interface, as a Rust `impl Store for PgStore` block
  states.
- Its methods cover the interface's by name, by how many parameters and
  results each has, and by the types of those. Only an interface whose
  methods state `paramCount` is matched this way, so a Rust type with a
  method of the right name but no impl block does not count. A type's
  methods include the ones it promotes from the types it embeds, and a
  pointer receiver and a value receiver count for the same type.

A type that embeds others gets each method from the type fewest steps
away that has a member of that name:

```go
type Mid struct{ Deep }          // Deep has a Run
type Both struct{ Mid; Near }    // Near has a Run too
type Server struct{ Repo }       // Repo is the interface above
```

`b.Run()` on a `Both` runs `Near.Run`. The `overrides` rules can't tell,
because neither `Deep` nor `Near` embeds the other, so
`stateImplementations` states `hiddenMember(Both, Run, Deep.Run)` and
`readsOverridden` reads it. `s.Find(1)` on a `Server` is short for
`s.Repo.Find(1)`, and `promotesFrom(Server, Find, Repo)` has the read
treated as one off `Repo`. A Rust type gets a trait's default body
without embedding anything, so neither is stated for it.

Some types and interfaces are counted apart:

| Case | What happens |
| --- | --- |
| A type in test code or a mock (`typeInTests`) implements it | It is never followed for production code and never makes a call ambiguous. When only such types implement the interface, the outcome says so. |
| A type covers some of the interface's methods and embeds a type the run did not read | The base may supply the rest, so the type counts as one that may implement it, and the call is not followed. A type that declares one of the methods with another signature doesn't count, since its own method hides the base's. |
| The base is a standard library type the adapter knows, such as `sync.Mutex` | The adapter states it as `libraryType` and its methods as `libraryMethod`, so the type gets those and no others from it. |
| The interface embeds one the run did not read and the adapter does not know | Its methods are not all known, so no call through it is followed. A Rust trait's implementations are each written as an impl block, so for `trait Store: Send + Sync` they are known anyway. |
| The one implementation gets the method from a library type it embeds | The outcome is `fromLibrary`: the call runs library code, so there is no body in the run to follow into. |
| A type embeds the interface and declares none of its methods, as `type Server struct{ Repo }` does | It doesn't count. A call on it runs the method of the value it embeds, which is of some other type. |
| The interface comes from a library | It has no node in the run and no `interfaceType`, so it is never matched by method set. |

A followed call can still be wrong. The one type in the run may not be
what the value is, and `unsure` on the outcome says there is a reason to
think so:

- The type has a field typed with the interface, embedded or named, as
  `type traced struct{ inner API }` does. Something else goes in that
  field, such as the library client that `traced` wraps.
- A method of the type takes or gives back something the adapter stated
  no `methodType` for, such as a type parameter, so nobody compared it
  with the interface's.

When several types implement the interface, one of them without either
reason is enough, and `implementationsUnsure(i)` is stated when there is
none. An ordinary question still follows a call that is in doubt. The
question about what a run reaches records it as one that may run.

The value may also be of a library type. An `*http.Client` has a `Do`
method, so it can be put in a field whose interface asks for `Do`, and
then the call runs the library's code. The adapter states
`libraryValueType` for each library type that could be such a value, and
`stateImplementations` matches those against each interface the same
way, as `libraryImplements(i, t)`. The call is still followed, and its
`followed` outcome lists those types under `libraryTypes`, so whoever
reports what the call reaches can give it a low confidence and say why.
This match is only by name and parameter count, so for `Do(req)` the list
also has `sync.Once`, whose `Do` takes a function. A type from a third-party
library is not known, so it is never listed.

`interfaceReadOutcomes` gives the outcome of each read off an interface.
`calleeOutcomes` reports a call left unfollowed as `throughInterface`,
with the outcome for each interface it reads off, and one whose
implementation gets the method from a library type as `fromLibrary`.
It looks at these before what the rules settled, since a Rust trait's
own method is a function the call may never run.

This rule and the one for a method that runs on a subclass do not
meet. The subclass rule puts the caller's class in place of a method's
own receiver while a walk follows one call, since one body serves
every caller. A value's declared type is the same on every walk, so
the interface rule works from a fact about the run, stated once. A
read off a class base, such as a Python abstract base with one
subclass, is followed by neither rule, since only a type marked
`interfaceType` counts.

```
wantedMethodSet(t)          asks for the types whose members t has
wantedMethodSetType(t, a)   t has a's members: itself, and each type it
                            embeds or extends, along hasAncestor
wantedMethodSetBase(t, x, b)  x, a base written on t or on a type t has
                            the members of, comes to the type b in the
                            run. A base that comes to none hides members
                            the run never read
wantedFieldInterfaces(t)    asks for the interfaces that the fields t
                            declares are typed with
wantedFieldInterface(t, i)  a field of t is typed with the interface i
wantedInterfaceRead(x, i)   asked with wanted: the read x reads its name
                            off the interface i
wantedInterfaceMember(x, t, m)  asked with wanted: the read x finds the
                            member m on t, the one implementation of the
                            interface it reads off
```

## Where a value came from

A summary records where the value in a slot came from: a column an
access writes, or a column it picks rows by. The adapter asks
`wantedSource(x)` about the expression in the slot, and the walk runs
forward from it:

```
sourceChain(x, x)  :- wantedSource(x)
sourceChain(x, z)  :- sourceChain(x, y), hop(y, z, value)
sourceChain(x, z)  :- sourceChain(x, y), hop(y, z, result)
sourceChain(x, o)  :- sourceChain(x, y), readsProperty(y, o, n)
sourceChain(x, o)  :- sourceChain(x, y), readsEntry(y, o, n)
sourceChain(x, o)  :- sourceChain(x, y), readsKeyed(y, o, k)
sourceChain(x, a)  :- sourceChain(x, r), converts(r, a, n)
```

A tenant or user id usually arrives as a string and gets converted:
`Number(req.params.id)`, `int(tenant_id)`, `params[:id].to_i`. The
conversion is a different value from its argument, so it is not a
value hop, and a value hop would let every other question take
`Number(x)` for `x`. Each adapter states the language's own
conversions as `converts(r, a, n)` at the call site, and only this
walk reads it. `wantedSourceConverts` keeps the step, so the answer
can say the value was converted from the input rather than read
straight off it.

The walk takes value and result steps and no instance step. An
instance step ends at a class, which is never where a value came from,
and asking for one would settle the callee of every call the walk
passes.

A guard asks a narrower question. It only has to say which input a
test reads, and a value a helper returned is not an input as far as a
guard is concerned. So `wantedInputRead(x)` seeds `inputChain`, which
takes the name hops and the same three reads and stops at a call. On
a Python service, following calls from the subject of every guard read
6% more rows than main, and stopping at a call reads under 1% more.
Both chains feed `sourceMember`, and the rules below read that, so one
reader serves both questions.

`readsEntry` is the Python and Ruby spelling of an entry read at a key
the source writes out: `request.headers["x-tenant-id"]`, `params[:id]`.
TypeScript records the same read as `readsProperty`, since an entry and
a property are one thing there. In Python and Ruby they are not, and
recording the read as `readsProperty` lets the property step settle it
wherever the object is a literal. Measured that way, 7 summaries of a
Python service and 21 of a Rails app changed: a dict's default was read
as the value a later write replaced, calls through an entry were
reported as unfollowed, and a different constructor was reached. So the
entry read has a relation of its own that only this walk reads.

The chain takes `hop`, which leaves out two steps on purpose. The
argument step would go from a route's `req` parameter to every call
of the route, which is the `callsFunction` join that reads a quarter of
a million rows on a Rails app and derives nothing. The property step
needs `contains`, and a parameter contains nothing. So the chain goes
into the object a property is read off instead, and the answer keeps
the property's name, which is how `req.headers["x-tenant-id"]` becomes
a path off `req`.

The question derives the chain's steps and what each member is, keyed
by the value asked about: `wantedSourceHop`, `wantedSourceRead`,
`wantedSourceKeyed` and `wantedSourceConverts` for the steps, and `wantedSourceParam`,
`wantedSourceWritten`, `wantedSourceCall` and `wantedSourceImport` for
the members. `sourceLeavesOf` rebuilds the walk from them and returns
each place it ended, with the path of properties read on the way.

Two ways can lead to the same member, and each gives a place:

```ts
let body = await res.json();
if (isWrapped) {
  body = body.data;
}
return body.items; // `items` or `data.items` of the response
```

Both ways end at `res.json()`, one with an empty path and one with
`data`, so the answer has that member twice. A reader that needs one
place can tell that there isn't one. In a loop, `page = page.next` makes
the path longer every time round, and the walk goes round once. A run of
`out = out.data || out` doubles the paths at each line, so the walk
follows at most eight paths to one member.

A parameter ends the walk whatever steps lead on from it. A parameter
of the unit is an input, and the adapter writes it as an `input`
value. A parameter of a helper the walk entered through a call's
result is where the walk stops, since mapping it back to the call's
argument would take `passesArgument`, the fan-out the walk leaves out.
A document about the helper states where its own parameter goes, and
the route's document says what it passes the helper.

Anything else with no step out of it is where the walk stopped: a call
whose function is not in the run, a literal, an import from a library,
an element of an array. The adapter reads a literal with its value
evaluator, a request object a pack declares as an input, and writes
the rest as `unresolved`, with the source text it stopped at.

### The names between a value and where it comes to

`resolves` leaves out a write it can't follow. When `load` is written as
`require("./fast").load` and then, inside an `if`, as a package's `load`,
only the project's function comes back. `wantedPassed(x)` asks for every
value on the way:

```
passedThrough(x, x)  :- wantedPassed(x)
passedThrough(x, z)  :- passedThrough(x, y), stepsTo(y, z, value)
passedThrough(x, o)  :- passedThrough(x, y), readsProperty(y, o, n)
```

`wantedPassedThrough(x, y)` is the answer, and the caller checks each `y`
for a name with several writes. Unlike `sourceChain`, this takes the
property step, so it goes on into the member an object contains. The
TypeScript adapter asks it only once a file has a `require` of a project
file.

## A type the callers declare

A helper often takes a session, a client or a connection without
saying what it is, because the code that calls it already did:

```python
def read_order(session: SessionDep, order_id: int):
    return get(session=session, order_id=order_id)

def get(*, session, order_id):
    return session.query(Order).filter(Order.id == order_id).first()
```

A recognizer that reads the annotation at the call site finds nothing
on `get`. The adapter records `instanceOf(x, t)` for every annotated
parameter and every annotated assignment. `x` is the key of the name,
and `t` is the key of the name or expression the annotation is written
as. An unannotated helper reaches that class through the argument step,
the same way it reaches any other value its callers pass, so a method
called on its parameter resolves to the one the class declares. "What
an instance reads" says why a field default does not come with it.

`typedAs` gives a value the class its own declaration states, and the
class of anything the value reaches by value steps. The argument step
is one of those, so a chain of unannotated helpers gets the type the
outermost caller declared. A name declared as a typed one, a fallback
with a typed branch, and a reassigned name that ends holding a typed
value get it the same way. `typedAs` has no walk of its own. It is a
stopping condition on `reaches`, like `comesTo` and `isWrittenAs`. It
stops at the declaration rather than at every class an instance step
reaches, because a caller that constructs its argument reaches the
class by an instance step too, and that class has no import to compare
against a declared one.

`wantedType` seeds the question, and the answers come back in four
relations: the types (`wantedTypedAs`), every argument passed directly
to the parameter (`wantedTypePassed`), the ones among those that have a
type (`wantedPassedTypedAs`), and the ones that are a parameter of the
caller (`wantedPassedParam`). `declaredTypesOf` reads all four.

When a direct caller passes a value it built or read, with no type, the
parameter could be anything that caller had, so the answer is none. A
caller that passes on its own parameter is treated differently. That
parameter's callers either declare a type, which arrives through
`typedAs`, or make no claim, in the same way that a fallback branch
which settles on nothing makes none. The common case is a helper that
nothing in the run calls, and refusing there would refuse every helper
it calls. Applying the same check to a caller further out would need
`not typedAs`, which the rewrite refuses, so only the direct callers
are checked.

Two callers can declare different types, and two type keys can be the
same class written two ways: `Session` in one file and an alias of it
in another. Only the adapter can tell whether they are the same, by
asking where each key comes from. So `declaredTypesOf` returns every
key it found, and the adapter applies the single-answer policy to what
those keys refer to.

## A value the callers pass

The argument step gives a parameter what each call passes it, and an
argument the rules read as nothing adds no answer:

```python
def pick(code):
    return Response(status=code)

def from_request():
    return pick(request.code)

def fixed():
    return pick(200)
```

`isWrittenAs` gives `code` one answer, `200`, so a single-answer reader
would take 200 for every caller. Written values follow the same rule as
types. A value has no single written value when a parameter it comes
through has a caller passing an argument that settles on nothing.

`placeBehind(x, at, name, needs)` lists the parameters on the way from
`x` to its answers. A parameter is a place by itself, so `at` is the
parameter and `name` is empty. Both columns are used for a property,
which the next section is about. The rule takes the value steps from
`x`, and the step from a call into its function's returns, which are the
two ways `isWrittenAs` reaches an answer. It stops at a call the walk
reaches, as `isWrittenAs` does: that call is the answer, and a reader
asks about it separately.

`mayBeGiven(at, name, y)` says that something gives `y` to a place, and
`isKnownAs(y, read)` says that the rules can read `y`.

A written-as question puts the places behind its value in
`wantedPlaces`. For each of those places, `wantedGiven` has a row with
`given` for everything given there, and a second row with `read` for what
the rules can read, or what is a parameter of the caller. A place that
many values come through is listed once for all of them. The question
asks for the places only when the value has an answer, since there's
nothing to refuse otherwise.

`writtenAnswersFor` gives no answer when something at one of the places
has a `given` row and no `read` row. The check is in the reader for the
same reason as the check on a call's returns: the demand rewrite refuses
the negation a rule would need.

A caller that passes on its own parameter makes no claim, as for types.
The difference from types is that every parameter on the way is
checked, and not only the direct callers. Each one is reached from the
value by the same steps, so its callers' arguments come up in the same
question. `relay(n)` passing `n` to `pick` adds nothing about `pick`'s
`code`, and the calls into `relay` are checked in turn. When nothing in
the run calls `relay`, its `n` adds nothing at all, the same as for
types.

A test calling production code fills nothing, since `passesArgument`
already leaves it out, so a stand-in a test passes never makes a
production parameter unread.

Three readers are left as they were. A read under one allocation site
(`writtenAnswersUnder`) takes the argument of that site's own call.
`writtenValuesOf` reads through `eachWrittenAnswerFor`, which keeps
every argument that settled, for a caller that wants each expression a
value can be. A parameter whose callers all settle reads as what they
pass, so one caller passing a literal still gives that literal.

The subject question is the third. It asks which object a receiver is,
so a recognizer can say a call is a storage read, and an adapter asks
it beside a `writtenValuesOf` read of every construction a caller
passes. Refusing one of the two while the other keeps the construction
makes the answer depend on which reader runs. Measured, it also cost
more than it saved: a helper's `db_session.query(...)`, whose one
caller builds a session and whose other caller opens one from a
project context manager, lost its storage read. So only the
written-value relation, `wantedIsWrittenAs`, gets the check.

## A write that gives something the rules can't read

A name with several writes has the same problem as a parameter with
several callers:

```python
path = "/orders"
if request.path:
    path = request.path
client.get(path)
```

The read has `/orders` or whatever came with the request. Nothing says
what `request.path` is written as, so `isWrittenAs` gives `/orders` as
the only answer, and a single-answer reader would take it for every run.

So a name with several writes is a place too, and `mayBeGiven` has a row
for each write. The rest of the check is the same. A placeholder counts
as read, because it's set aside once the name has another answer.
`writtenValuesOf` still lists every answer.

The same value can be a write of one name and an argument for a
parameter, and only the argument may be the caller's own parameter. So
the rows say where a value was given, and the reader looks for a `read`
row at the same place.

A parameter that its own function writes again, as in
`if path is None: path = "/orders"`, is one of these writes. It counts
as read once a call passes it something the rules can read, so without
a known caller the read has no single value.

A property has the same problem when several bodies write it:

```python
class Orders:
    url = "/orders"

    def configure(self, settings):
        self.url = settings.orders_url

    def list(self):
        return client.get(self.url)
```

For `self.url` the place is the object together with the property's
name, and `mayBeGiven(at, name, y)` has a row for each `y` that the
object contains under that name. The object is part of the place because
a member that a subclass overrides on one object can still be what the
read gets from another. An overridden member counts as read, since the
read doesn't get it. The rules don't ask whether anything calls
`configure`.

Most properties are written once, in a literal or a constructor. A read
of one either has the answer of that write or none, so it is left out of
`placeAt`. `writtenAgain(obj, name)` lists the properties with more than
one write. A read that may get several objects is listed as well,
because the property can be readable on one of them and not on another.

```go
type Server struct { router chi.Router }

func (s *Server) init() { s.router = chi.NewRouter() }
```

`Server` contains its own declaration of `router` beside the router that
`init` makes. A declaration writes nothing, which Go says with
`noValue`, so it counts as read and `s.router` still has one value.

The object can be one nobody can read, too. When `opts` is
`{"url": "/orders"}` or whatever `given()` returned, `opts.url` has a
value the rules know from the first object and nothing from the second.
So the places behind `opts` are places behind `opts.url` as well, and
`needs` is `known object` for them: everything given there has to be an
object that `objectOf` finds. A text has no property to read, so it
counts as unknown. A placeholder or a `null` counts as known, because
the read fails there and gives no value.

## What a call passes

```js
// routes/helpers.js
helpers.setupApiRoute = (router, verb, name, ...args) => { ... };

// routes/write/users.js
const { setupApiRoute } = require("../helpers");
setupApiRoute(router, "get", "/:uid", controllers.get);
```

A function leaves part of what it does to its callers, here the method
and the path. `passesArgument` goes from an argument to a parameter
through the name a function was declared under, and it doesn't find this
call. These relations start at the call and follow what it calls:

```
runs(c, f)                the call c may run the function f: through any
                          name, member, import, fallback or factory that
                          leads to it, as a constructor, as a subclass's
                          method, or as an entry of a table
arrives(c, p, x)          c gives the parameter p of such a function the
                          value written at x. When x is a parameter too,
                          the reader asks about that one next
arrivesByDefault(c, p, d) p has the default d. A reader drops it when the
                          same call has an arrives row for p, or may have
                          passed it something nobody read
arrivesUnread(c, k)       nothing says what c passes from position k on,
                          after a spread or a bind
choosesCallee(c, x)       the function is one of several, so c may run
                          something else instead
mayRunEntry(c, f, x, n)   c takes f out of a table under the name n, with
                          a key that is only partly written out. dispatch.ts
                          compares the two, since a rule can't
handsOver(c, y, x)        c passes y, which is x or an object written with
                          x in it, so code behind c may call x
```

`arrivalsAt` asks about calls and `callersOf` about functions. Both read
the same `runs`.

**From a function to its calls.** Following the callee of every call in a
project to find the few that run one function would cost more than the
rest of a run. So `mayRun(c)`, in `mayRun.ts`, picks calls by name, and
`runs` says what each of those runs. The walk asks what a call runs too,
and the engine keeps the rows, so a call on the list costs little more
than looking it up. The walk doesn't ask about most calls in tests, and
those never count for production code. So `worthAsking(c)` leaves them out
before anybody asks what they run, unless one of the functions is a
test's own.

`mayBe(x)` starts at the function and goes to every name that a binding,
an import, an export, a parameter or a factory gives it. If something
stores it under the name `get`, every call of a `.get` in the project may
run it, whatever the call is made on.

A `.get` that isn't called may be the function too, as in
`const read = store.get`. In a project where forty classes have a `get`,
taking each of them for the function would soon bring in most of the
project. So a member with the right name is only `worthFollowing`, and so
is a call that the function is passed to. One step on from there says
whether it leads back to the function.

`table[name]` and `send(name)` don't say which entry they take. Each one
in the project is worth following when something stores the function under
a name. A subscript in Ruby or Python never gives back a member of a
class, so those only count for a function written into a list or a hash.

The search never looks for the objects that have the function. An earlier
one did, to leave out the calls made on something else. In a Rails app it
marked 20,000 objects to find the callers of 12 functions, because every
module and instance around such an object may have it too, and that made
the first run 40% longer.

When an object's class has a method for it, a subscript runs that method:
`def [](key)` or `def self.[](key)` in Ruby, and `__getitem__` in Python.
`runs` and `arrives` find the method through `subscript(site, o, x)`. The
step that leads from `o` to the class says whether `o` is an instance or
the class itself, and `runsForSubscript` says which method each one runs.
Nothing goes on from the subscript to what the method returns, so
`fetch(Config["URL"])` still has a URL that nobody read.

A subscript doesn't say which method it runs, so the one name `[]` fits
every subscript in the project. Only the class itself runs its
`def self.[]`, though, and a class goes to few places. For that method
`mayBe` starts at the class too, and `mayRun` has the subscripts on
whatever may be the class. A Rails app with 7,500 subscripts has 500 on
a constant. For the `[]` of an instance, `mayRun` still has every
subscript, since instances go everywhere.

`mayRun` still has more rows than are true, and `runs` decides. It must
not have fewer. A step that `runs` follows and `mayBe` doesn't take loses
a caller. None of these relations says which function a row is for,
because a row for each pair of an expression and a function runs out of
memory in a large project.

**A call that runs what its caller passes.** Two callers can share one
call and mean different functions:

```js
const relay = (fn, key) => fn(key);
relay(load, "PORT");
relay(store, "HOST");
```

`runs` gives `fn(key)` both `load` and `store`, and the second caller
never runs `load`. `calledParameter.ts` has what a reader needs to tell
them apart. `calleeChecksAt` says which parameter a callee comes from, and
which functions the call runs whoever calls it. `calleesPassedAt` says
what one call passes for that parameter, or that it passes on a parameter
of its own, and then the reader goes on to the next caller. They are two
questions because the first is asked at every call of a chain and the
second only where a parameter decides.

**Callers nobody can read.** `pool.submit(load, "/users")` runs `load`,
and the call is in a library. `callersOf` gives that call too, with
`passes: "handedOver"`, unless a function of the project takes `load` in
a parameter or the call gives it back, since the rules go on from both. A
bound function is `"moved"`, and so is `load.call(null, "/users")`,
because the arguments of the call are not where the parameters say. The
reader then knows that the function runs from there with something it
can't read. A class instance passed to a library counts for none of its
methods.

`box.save(key)` is harder, when `save` is a name of the function and
nothing says which object `box` is. The call may belong to any class with
a `save`, so it is not in the list. `mayHaveUnreadCallers` says that there
is such a call. A receiver that a library exports doesn't count, and
neither does one that the rules found an object for. For a method that a
subscript runs it always says so, without a look at what each subscript
in the project is on.

A class's own method in Ruby and TypeScript has one more case.
`Config.read(key)` reads `.read`, and in `kind.read(key)` the adapter
writes down `read`, since `kind` could be an instance. When `kind` is
`Config`, no rule finds the call. So `mayHaveUnreadCallers` looks at the
calls of a `read` too. It says that there may be more callers if one of
them is on `Config`, or on something nobody knows.

Nothing here follows a decorator's own code into the function it wraps
when the decorator is a library's, so a route handler has no caller.

**In a cache.** A question about a call depends on the keys in the rows
behind it, and a later run asks it again when a fact about one of them
changed. A question about a function also depends on every call by one of
its names, and a call written since the last run has a key the last run
never saw. So `callersOf` notes a lookup with the callers it gave, and
`callersAgain` makes the same lookup in the later run. TypeScript doesn't
need it. Its cache goes by files, and `readPossibleCallersOf` records the
search for the files that may have a caller.

## The anchor behind a receiver

Sometimes a pack needs the call itself back, and a yes or no is not
enough. Mongoose is an example: `model("User", schema)` is the anchor,
and the pack reads the model name and the collection off that call's
own arguments. The receiver in front of a matched method can be the
model, a construction of it (`new User({...})`), or a document a query
returned (`await User.findById(id)`). Each is a different number of
hops from the anchor.

`anchorChain` is the reachability relation that covers all three.
Starting from the value asked about (`wantedAnchor`), it follows the
name hops (`nameHop`), imports through the export table, a call to its
callee, and a method's callee to its receiver.
Every call the chain passes goes into `wantedAnchorCall`, keyed by the
value asked about.

The chain returns candidates instead of one answer. It has no way to
rank a nearer call above a farther one, and ranking inside the rules
would amount to a depth bound written another way. The asking side
filters the candidates against its own origin (which module, which
callee name) and applies the single-answer policy: exactly one distinct
match is the anchor, and none or several is a refusal.

The demand stays on the base facts listed above. Nothing here pulls in
`reaches` or `callsInto`, so asking about a receiver does not pay for
the call-graph closure.

## The subject behind a registration

Discovery asks one question over and over: is this receiver the app,
the router, the thing built by calling what a library exports? The
answer decides which `.get(...)` calls are routes and which `.use(...)`
calls are mounts. Any language feature that moves a value is a place
the receiver can be written: a class field, a destructured name, a
property on an object another file built. A walker that lists those
spellings one by one falls behind the language, so discovery asks the
rules instead.

The answer comes back in two relations, both seeded by
`wantedSubject`. `wantedSubjectWritten` is the written-value walk from
the receiver asked about, so the asking side can apply the
single-answer policy over everything the receiver could be.
`wantedSubjectConstruction` keeps only the answers that are a call or a
`new`, and pairs each with where its callee was imported from, through
however many aliases the callee went. The asking side checks that pair
against the (module, name) a pack declares: exactly one distinct
construction with a matching origin is the subject, and none or several
is a refusal.

The construction end needs no fact of its own. Every call, `new`
expressions included, is already a `call` fact, and the join against
`comesFrom` picks out the ones that seed a subject.

Every call is written as itself. This is the same base case that makes a
class its own ancestor at the top of the chain. So when an adapter asks
`wantedSubjectWritten` about a call directly, the answers include the
call itself as well as whatever the walk reaches. A call with one other
answer would then count as two and be refused as ambiguous.
`writtenAnswersFor` drops the row whose answer is its own key before
counting, and every adapter reads the relation through it. The other
questions keep that row, since a function or an object comes to itself
and that is the answer a caller wants.

A name that is set to a placeholder until a guard fills it in also has
two answers, for example `_client = None` at module level and
`_client = make_client()` inside a getter. An adapter marks the
placeholder write with `placeholderValue(x)`, and the answer readers
set it aside whenever the key has another answer. A name written only as a placeholder keeps that answer.
`valueLeftByWrites` sets `null` and `undefined` aside in the same way
when it compares the writes to a name.

A name bound to a call is a separate case. Its only answer is the call.
The rule that treats a call as written as what its callee returns fires
only for the call itself, and never for a name that reaches the call.
The same goes for a function that returns another function's call:

```ts
function build() { return { prefix: "/api" }; }
function made() { return build(); }
```

Asked about `made()`, the rules list `build()`, and also the object
`build` returns. The two are one value, so the reader has to pick, and
which one is right depends on what it is going to do:

- `writtenValueOf` follows each call to the one value it comes down to,
  through any number of functions, and gives the object. `settledByKey`
  is the same for several keys and for `wantedSubject`. Each call on the
  way is asked about in turn. A call whose function returns more than
  one value stays a call.
- `writtenStepOf` gives the expression before any call is followed,
  which is `build()`.
- `evaluatedValueOf` starts from that step. A value evaluator runs the
  call with the arguments it was given. If it got what the function
  returns, `path("a")` would read as the function's own template,
  `/api/{name}`.

A helper that returns its argument makes this expensive. With a hundred
callers that write `config = withDefaults(config)`, each of those calls
can give what all the others give. So the readers ask about a few calls
first and stop at the second different value, because a call with two
values stays a call whatever the others give. They ask about more calls
only while those didn't decide it. `writtenValuesOf` still asks about
every call that is an answer of its own key, since it lists them all.

That rule takes each return of the function on its own, and a return
the rules read as nothing adds no answer. So a function with `return 0`
in an `except` and `return total` after a loop over a name an augmented
write leaves unstated would be written as `0`, which is what it returns
only when the directory is missing. A call is written as something only
when every return of its function is. Each written-as question lists,
for a call it asks about, every return in `wantedResultReturn` and the
returns that reached an answer in `wantedSettledReturn`, and
`writtenAnswersFor` gives the call no answer when the two differ. The
check is in the reader because the demand rewrite refuses the negation
a rule would need.

## The calls a body runs

A pack that claims a callback as a unit of its own, such as the
function a `useQuery` call runs, looks for the calls among the calls
its parent's body runs. Each adapter's summary walk decides which
nested functions it reads as part of a body, and `runsCall` gives the
same list from the facts:

```
runsCall(f, r) <- makesCall(f, r)
runsCall(m, r) <- callAtLoad(m, r)
runsCall(f, r) <- containsFn(f, g), inlineFn(g), runsCall(g, r)
```

`makesCall` stops at every nested function, and `inlineFn` says which
of them the summary walk descends into. TypeScript descends into an
arrow or a function expression and stops at a declaration, a method
and a constructor. Python descends into a lambda and stops at a nested
`def`. Ruby descends into a block and into a `->` lambda written as an
argument, and stops at a `def`, any other lambda and a class.
`callInBody` closes over every `containsFn`, a nested declaration
included, which is more than any summary reads.

A caller asks `wantedCallsRun(f)`, and `callsRun` returns each
function's calls in source order: by where a call starts, and a call
before the calls inside it, which is the order a walk down the tree
reaches them. Every adapter keys a node by its file and span, so the
order is read off the key.

Ruby states its blocks as functions here. A block's calls are also in
its method's `makesCall`, so nothing that reads a method's calls
changes. A block's own `makesCall` lists the calls written as calls in
it, through the blocks inside it. A bare name that Ruby runs as a
method, `notify` with no arguments, is in the method's `makesCall`
only. Stating it on the block as well would change what a proc in a
dispatch table calls, which `wantedDispatchThrough` reads, and that
change needs its own look. `callBlock(r, b)` says which block a call
is written with.

Two things are left out. A call in a parameter default is in no
function's `makesCall`, though a TypeScript or Ruby default runs on
each call. A `->` lambda written as an argument inside a Ruby block is
contained in the method around both, so the block's own `runsCall`
does not reach its calls.

The other direction starts at a call and goes out through the callers
of the function it is in:

```
leadsToCall(r, r)  <- wantedCallsLeadingTo(r)
leadsToCall(r, c)  <- leadsToCall(r, via), runsCall(f, via), callsFunction(c, f)
```

Express runs middleware in the order it was registered, and a route
registered inside `registerRoutes(app)` comes where that call is. Two
registrations in different functions are put in order at a call
leading to each that is written in the same function. A call at the
top of a file is in no function's `makesCall`, so the chain ends
there, and the asker compares such calls by where they are written.
`wantedLeadsToCall` keeps the rows past the question, since
`leadsToCall` feeds a demand on `callsFunction` and is cleared with it.

The JSX elements a component renders are listed the same way, so a
pack that claims the handler an element is handed finds the elements
the component writes in an arrow handed to `items.map`, and not those
of a function the component declares:

```
runsElement(f, e) <- rendersElement(f, e)
runsElement(f, e) <- containsFn(f, g), inlineFn(g), runsElement(g, e)
```

A caller asks `wantedElementsRun(f)`, and `readElementsRun` returns the
elements in source order, an element before the elements inside it.

## The functions a run reaches

A handler that calls a service that calls a repository writes to the
database, and its own body doesn't say so. A summary walk starts at the
bodies a run knows about, such as routes and `main`, and needs every
function the calls in them lead to. `reachedBody` is that set. A body is
usually a function. It can also be a file that runs calls as it loads,
or a Rust static whose value makes one:

```
reachedBody(f)        <- wantedReach(f)
reachedBody(g)        <- callRuns(r, x, g)
reachedBody(g)        <- callHands(r, k, x, g)
reachedBody(g)        <- callGives(r, o, n, x, g)

reachedCall(f, r)     <- reachedBody(f), runsCall(f, r)
callRuns(r, x, g)     <- reachedCall(f, r), call(r, x), invokes(r, g), func(g)
callRuns(r, x, g)     <- reachedCall(f, r), callsEntryAt(r, s), entryAt(s, x), comesTo(x, g), func(g)
callRuns(r, x, g)     <- reachedCall(f, r), loopsOver(r, x), comesTo(x, g), func(g)
callRuns(r, x, g)     <- callPicks(r, x, i, n, t), contains(t, n, g), func(g)
callHands(r, k, x, g) <- reachedCall(f, r), callArg(r, k, x), comesTo(x, g), func(g)
callHands(r, k, x, g) <- reachedCall(f, r), callArg(r, k, l), listsEntry(l, x), comesTo(x, g), func(g)

callPicks(r, x, i, n, t) <- reachedCall(f, r), call(r, x), readsFrom(x, i, n),
                            followedImplementation(i, n, t)
```

A rule above that ends in `comesTo(x, g)` has a second form that ends in
`givesBack(x, g)`, for a call that returns the function.

`callRuns` has every function a call may run: the one its callee comes
to, the one a call it is made on returns, each entry of a table it picks
from, and the method of each type a value may be (`callPicks`, covered
below). A loop runs what it goes over when that is a function, and the
reader leaves the loop out when it isn't. A function passed to a call is
reached too, at the position the call writes it in, because the callee
may call it. So is each function in a list the call passes. `x` is the
expression the function was read from.

The rules reach too much in two cases. A rule can't subtract, so
`reachedBodies` takes these out and walks from the starting bodies again
over what is left:

- When `Sub` extends `Base` and both declare `run`, `sub.run()` comes to
  both methods. The reader every other question uses, `withoutOverridden`,
  settles each `x`. It settles one expression at a time because a table
  can have `base.run` in one entry and `sub.run` in another, and then both
  methods run.
- In `func withTx(fn func()) { fn() }`, `fn()` comes to whatever any
  caller in the project passes. Following it would have each caller run
  what all the others pass. The call that passes a function already has it
  in `hands`, so `fn()` lists none of them, and `callsParameter` says
  which parameter it is. `wantedCallersPass(r, g)` has the functions to
  leave out. A helper that loops over a list of functions, or over the
  parameter itself, is read the same way. One that passes `fn` on leaves
  the same functions out of its `hands`, and `wantedCallersPassOn(r, k,
  p, g)` has those. It can pass `fn` on as it is, `lib.Do(fn)`, inside a
  wrapper, `lib.Do(wrap(fn))`, or in a library's struct,
  `&lib.Server{Handler: fn}`. "What depends on the caller" below has the
  calls that do list them.

The walk also skips a function with no body, `noBody(f)`.

A caller asks `wantedReach` with every body it starts at. The relations
above pass demand on, so they are cleared with the question, and
`wantedReachedCall`, `wantedCallRuns`, `wantedCallHands` and
`wantedCallGives` keep the rows.

Three questions are left to the caller. Whether a call runs exactly one
function is a count, which a rule can't make. Why a call was not
followed comes from `calleeOutcomes`. A table read by the start or the
end of a written key, `` steps[`run_${name}`] ``, compares strings, so
`dispatchOutcomes` matches those entries and the caller asks again from
the functions they come to.

### Functions kept in a field

```go
var root = &cobra.Command{Use: "tool", Run: check}   // the library calls check

func main() {
	app.Action = serve
	app.Run(os.Args)          // the library calls serve
	run.Do(run.Job{Work: mine}) // the project's own Do calls job.Work()
}
```

A command line library, a server or a worker pool takes its functions in
a struct, so no call in the project runs them and no argument passes
them. `callGives(r, o, n, x, g)` finds the function `g` in the field `n`
of the value `o`, for a call `r` that writes `o`, is made on `o` or
passes `o`:

```
callGives(r, r, n, x, g) <- reachedCall(f, r), holdsProperty(r, n, x), comesTo(x, g), func(g)
callGives(r, o, n, x, g) <- reachedCall(f, r), call(r, m), readsProperty(m, o, k), givenFunction(o, n, x, g)
callGives(r, o, n, x, g) <- reachedCall(f, r), callArg(r, k, o), givenFunction(o, n, x, g)
```

The last two each have a second form for a value under another name,
which goes through `reaches(o, s, kind)` to the name `s` the field was
written on.

`givenFunction` is a fact. `reachedBodies` works it out before it asks
the question, from every write to a field in the run, and adds the values
that a helper such as `setup(app)` writes to through its parameter.
Asking about each value a reached call has costs more, because it follows
every one of them into the parameters it fills, and almost none of those
is ever given a function.

The function goes in `hands` with the field as its position. The reader
keeps it only when both of these are true:

- The type of `o` is a library's, which `wantedGivenType` says by having
  no row for `o`. A function in a field of the project's own type is run
  by whichever call reads the field, so handing it on as well would have
  the code that builds the struct do what that call does.
- The call runs none of the project's functions. A project function that
  is given the value makes calls of its own, and those are asked about.

A function written to a field, `app.Action = serve`, is handed on by
every call on that value or with it. The rules don't order a write and a
call, so that includes a call above the write.

A call that reads the field itself runs what was written there, on the
same value or by a helper that value is passed to:

```
callRunsWritten(r, x, g) <- reachedCall(f, r), call(r, m), readsProperty(m, o, n), givenFunction(o, n, x, g)
callRuns(r, x, g)        <- callRunsWritten(r, x, g)
```

The write may come after the call, or on a branch that isn't taken, so
the function is one the call may run.

### A call of a function nothing leads to

`callsKept` on a call says that something can run there which `runs`
doesn't have, so a summary has to say so. It is set in four cases:

- `runs` is empty, and the function is in a field, an entry of a list or
  a map, or a variable that is given something.
- Some function writes to a field of that name through a value it was
  given, as a setter does, and the write wasn't followed to this call.
  This goes by the field's name alone, so another type's field can set
  it.
- The value called can be something the rules didn't follow, as the next
  section says.
- Callers pass more functions than the call can list. `passedByCallers`
  then has the number, as "What depends on the caller" says.

A call of a library's function leaves it false. So does a call of an
interface's method, where `oneOf` says what is missing.

### What else a value may be

```go
step := load
if verbose {
	step = lib.Trace
}
step()
```

The rules find `load` behind `step`, and nothing in the project for
`lib.Trace`. A reader that looks at the answers alone takes `step()` for
a certain call of `load`. So the question also lists every value `y`
behind the expression `x` a function was read from, and the values `z`
that each one steps to:

```
asksWhatElse(x)       <- callRuns(r, x, g)
behindValue(x, x)     <- asksWhatElse(x)
behindValue(x, z)     <- behindValue(x, y), nameHop(y, z)
wantedNextValue(y, z) <- behindValue(x, y), nameHop(y, z)
```

The last two rules are repeated for an import, a call's result and a
member read off an object. `otherValueOf` then checks every `y`. It is
settled when it is one of these:

- a function with a body
- nil or another placeholder, a list or a map, or an object the run makes
- a value that steps to one of its own, where every write to it is one of
  the steps

Anything else leaves the call possible and sets `callsKept`. That
includes a value no fact says anything about, so a construct that an
adapter doesn't state yet gives a mark and never a certain answer.

Some values need more than that:

- `s.hook`, where the rules only find the declaration of the field
  (`noValue`), was not read. The struct it is read from is checked as
  well, since another one can have another function there.
- `auth(list)` steps to `list` in the other questions, because the
  closure it returns calls `list`. This question leaves that step out. A
  call of `auth(list)` runs the closure whatever `list` is.
- `either(load, lib.Help)` gives back one of its arguments, so the
  arguments at that call are checked.
- A call that picks an entry of a table has every entry it can pick
  checked, along with the table.

`callHands` and `callGives` ask the same, and set `mayVary` on the entry
of `hands`.

A parameter ends the walk. What a caller passes there counts at the
caller's own call. A function found beside it is only one the call may
run:

```go
func run(step func()) {
	if step == nil {
		step = load
	}
	step()       // callsParameter and callsKept
	lib.Do(step) // an entry of hands with no functions, and mayVary
}
```

`load` isn't listed at either call. The parameter was written again, so
`callsKept` is set on the first one. `passesDefault(r, k)` finds the
second, and `givesDefault(r, n)` finds `&lib.Server{Handler: step}`.

### What depends on the caller

```go
type Opts struct{ before func() }

func run(o Opts) { o.before() }
func one()       { run(Opts{before: check}) }
func two()       { run(Opts{}) }
```

`o.before()` comes to `check`, and from `two` it doesn't run at all. So
`mayVary` is true on the call, and `check` is a function it may run.
`mayVary` on an entry of `hands` says the same about what a call passes.

A step from a parameter to a caller's argument is the only one that
depends on the caller. `callerDecides(x)` is true when some way from `x`
takes such a step. `reachesWithin(x, y)` takes every other step
`reaches` does, so what it finds is there for every caller:

```
callerDecides(p) <- passesArgument(r, p, a)
callerDecides(x) <- stepsTo(x, y, kind), callerDecides(y)
callerDecides(x) <- readsProperty(x, o, n), callerDecides(o)

wantedCallerDecides(x) <- callRuns(r, x, g), callerDecides(x)
wantedKnownHere(x, h)  <- callRuns(r, x, g), callerDecides(x), reachesWithin(x, h), func(h)
```

A function depends on the caller when `callerDecides` is true of each
expression it was read from and `wantedKnownHere` has no row for it. The
question asks for every function `x` comes to within the function. Asking
about one `x` and one `g` at a time has the engine work through every pair
of values between them, and took ten times as long on one project.

A field can also be written again, so `mayVary` is true when `callsKept`
is, or when the function came from `callRunsWritten`.

A call of a parameter leaves what callers pass out, so that one caller
doesn't do what another passed. That is right as long as the run gets to
the call through a caller. It may not:

```go
func auth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) { next(w, r) }
}
```

A route starts at the function `auth(list)` returns, and the call that
passes `list` is in the startup code. The call `next(w, r)` then lists
what callers pass, up to `MOST_FOLLOWED` functions, and each is one it may
run. With fifty routes behind `auth`, a list says nothing about which one
it is. The call then lists none, `passedByCallers` is 50, and `callsKept`
is true. An entry of `hands` has `mayVary` true and no functions.

A call lists them when a function around it, up to the one that has the
parameter, can run without a caller of that one. Such a function is one
the run starts at, or one that a call reaches from outside and that wasn't
made there. `auth(list)()` makes the function and runs it in one place,
and so does `h := auth(list)` followed by `h()`, so the call that passes
`list` is on the way and `next(w, r)` lists nothing.

### When a value may be one of several types

```go
type Store interface{ Save(id int) error }

func (s *Server) handle() { s.store.Save(1) }   // Pg and Mem both implement Store
```

Nothing in `handle` says which `Save` runs, so the call may run either
one, and both are reached. An ordinary question about `s.store.Save`
still finds neither, because its reader takes an answer to be what the
call does run.

A call is followed this way into at most 10 functions, `MOST_FOLLOWED`.
Above that nothing is followed, since a route that calls one of a
hundred drivers would otherwise do what all of them do. The limit is on
functions and not on types, because many types can share the method of
one they all embed. A rule can't count, so `stateImplementations` counts
once a run, for each method of each interface, and states
`followedImplementation(i, n, t)` when the call can be followed. The
rules never walk into the functions of a call above the limit.

`oneOf` on a call has the number of types in the run and how many of
them were followed. It is null when a value can be only one type. When
one type in the run implements the interface and the value may be of a
type outside it, `types` is 1 and `followed` is `some`:

| `followed` | What it means | What a caller records |
| --- | --- | --- |
| `all` | The functions in `runs` are the only ones the call can run. | One function: the call runs it. Several: each is a possible call, one of N types that implement the interface. |
| `some` | A type may implement the interface through a base the run didn't read, or gets the method from a library, or a library type fits, or `implementationsUnsure` is stated. | Each function in `runs` as a possible call. |
| `none` | The types have more than 10 functions, or the interface embeds one whose methods aren't known. | A gap with the number of types, and each function in `runs` as a possible call. |

`runs` can have functions when `followed` is `none`. The value of
`s := pick()` may be a `Pg` that one return of `pick` makes, and any
`Store` that another return takes from a field. The call then runs
`Pg.Save` or one of the methods not followed, so `Pg.Save` is only
possible. The same goes for a function declared to return a `Store` that
only ever returns a `Pg`: the declared type counts, and the call is
recorded as one of several.

### Inline functions and tasks

What a function literal does belongs to the function it is written in
only when it runs while that function does:

```go
withTx(func() { save() })       // in place: withTx calls its parameter
go func() { save() }()          // a task, which runs beside the function
safe.Go(func() { save() })      // a task: safe.Go starts its parameter
OnSave(func() { save() })       // later: OnSave stores it in a variable, and Fire calls that
r.Get("/", auth(func() { ... })) // later: auth returns a function that calls it
```

The adapter states `inlineFn` for a literal that may run in place. Where
it does run comes from following the argument: into the parameter it
fills, and to the calls of that parameter, through other functions it is
passed on to. `wantedCallOfParam` and `wantedPassesParam` have those
calls.

| Where it runs | What the walk found | What it becomes |
| --- | --- | --- |
| in place | it is called where it is written, or some call of the parameter runs it during the call | part of the function around it |
| in a task | the go statement calls it, or every call of the parameter found is started or is inside a task | a unit, and the call that starts it is marked |
| later | a call of the parameter is inside a function that runs later, or another call in the run comes to the literal | a unit that those calls point to |
| later | it is in a field of a library's value | a unit that the call handing it on points to |
| not known | a library takes it as an argument, or the callee stores it and nothing calls it from there | part of the function around it |

A literal can be the first kind and the third, when the callee calls it
and stores it too. Then it is a unit, and what it does is also counted
with the function around it.

`BodyReach.inline` lists the functions that run as part of a body, and
its `calls` include theirs. `hasUnit` is false for a body that only runs
as part of another. Every body a run reaches either has a unit or is in
the `inline` of one that does. A body the run starts at always has one,
such as a route handler written as a literal.

A call that starts a task has `startsTask`. A call that passes a function
which something starts has `asTask` at that position in `hands`, for a
named function as well as a literal. The functions a task calls are
still reached from the body that starts it.

### Cost, and asking about one body

The rules read the same number of rows however much code nothing
reaches, because no body joins two relations of the closure. Adding
`reachedBody(f)` and `reachedCall(f, r)` in front of `callRuns(r, x, g)`
gives the same bodies, and has the engine work backwards from every
function in the project to find out which calls run it.

An adapter that caches each body on its own has to know what that body
depended on, and one question for the whole closure doesn't say. The three
rules that grow the closure are the only ones it has to leave out. It
then asks about one body, reads what that body's calls run, and asks
about those next. A test does this with a ledger recording, and gets the
same bodies with each one's files kept apart. No adapter does it yet.
One thing is lost that way: where a literal runs, when that depends on
the function it was passed to, since that function is another body.

## The calls a class body makes

A library that declares things in a class body, as ActiveRecord does
with `has_many :items` and `scope :recent, -> { ... }`, is read
through the calls the body makes outside every method. `classBodyCall`
lists them:

```
classBodyCall(c, r) <- bodyCallAt(c, k, r), objectValue(c)
classBodyCall(c, r) <- classBodyCall(c, outer), runsBlockInPlace(outer), callBlock(outer, b), bodyCallAt(b, k, r)
```

The first rule takes the class's own statements, which `bodyCallAt`
lists through the branches of a conditional. The second follows a call
into the block it is written with when the call runs that block in
place, so a call inside `included do`, `with_options do` or
`%i[a b].each do` is the class body's too. Ruby runs the block of a
loop, `tap`, and `class_eval` and its kin there and then, and the
adapter states those without a pack. It states a pack's body block
where the class body reads one, the same place it reads the block's
statements as the body's own. Any other block runs later or configures
its call: the block of `after_commit do` runs when a record is saved, a
Minitest `test "x" do` block runs when the test does, and the block of
graphql-ruby's `field :x do` declares the field's arguments. Their
calls are not the class body's. A method, a lambda and a nested class
are not blocks, so their calls stay out.
Only Ruby writes a block there. Python states a class body's call
statements, and TypeScript the statements of a class's static blocks.

A caller asks `wantedClassBody(c)`, and `classBodyCalls` returns each
class's calls in source order, read off the keys the way `callsRun`
reads them.

## Explaining an answer

When the same rules are evaluated under `@suss/datalog`'s `witnesses`
algebra, every derived fact keeps the rule that fired and the facts it
used, so `proofOf` can rebuild the derivation tree of any answer on
demand. `explainResolutionProof` flattens that tree into a chain a
person can read. The step rules become the hops, `reaches` connects
them, and the base cases ("x is already a function") end a chain without
adding a hop. Each hop comes with one sentence explaining why it is
true, generated from the rule's own name: `alias`, `import`,
`argument`, `factory unwrap`, and so on.

Two kinds of detail are nested under a hop instead of appearing as hops
of their own. An `import` hop lists the barrel files that forwarded the
name. A `declared wrapper` hop depends on a pack declaration and not on
source, so the explanation shows it as an assumption: "a pack declares
that withSentry from @sentry/serverless passes argument 0 through to its
result". A proof cut short by the depth cap says that it was cut short.

The atoms in a proof are the node ids the adapter interned, so both
functions take a `describe` callback that turns an atom into source
terms. `renderExplanation` turns the flattened chain into printable
lines. `suss ask 'why does … reach …'` runs this whole pipeline.

## Questions share their rows

A question about `run` and one about `again` in the code below walk the
same alias to the same function:

```ts
const run = load;
const again = run;
```

The second question finds the walk from `run` already derived and adds
one hop to it. Most questions of a run overlap this way, since a helper
or a base class is behind many values.

The rows can't stay for a whole run, because a large project would need
many times its memory for them. So the questions come in groups.
`askResolution` puts a question into the open group and closes the group
once it has as many rows as `groupLimit` allows. Closing clears every
relation in `queryFacts` and leaves the answers, apart from one that
another rule reads. It happens between two questions only, so a question
that needs more rows than that still gets its whole answer.

The limit weighs time against memory. A smaller group derives the same
rows more often, and a larger one keeps rows that nobody asks about any
more. For most projects it's `GROUP_ROWS`, while enough heap is free.
When the remaining free heap (`heap_size_limit - heapUsed`) is short,
such as in a small CI container or late in a large monorepo extract,
the limit shrinks to a fifth of the free heap (at 800 bytes per row,
including its index entries and notes), down to zero when no heap is
free. `heapUsed` includes uncollected garbage, so a conservative reading
closes a group early and costs a little time rather than memory.

A project may have a question that needs about as many rows as that by
itself. In the TypeScript adapter, the functions that walk a syntax tree
call each other, so a question about one of their parameters needs most
of the package. With a fixed limit, the group closed after each such
question, the next one derived the same rows again, and the package took
13 times as long. So the limit follows the largest question of the
database so far. A group has room for four of those, up to a fifth of
the heap that is still free. If even that is less than a question needs,
the run is slow again, but it doesn't run out of memory.

The rows a question adds measure its size. A question adds less than it
needs when some of the rows are there already. Once a group closes they
are gone, and the next question that needs them adds them all. The rule
profiler counts the questions, the closings and the rows that went. When
the rows that went are many times what the largest question added, the
run is deriving the same rows over and over.

A question under an allocation site also has a budget. One that runs out
of it takes back the rows it added and leaves the others.

### Rules that fit the project

No language states every relation the rules read. Go has no keyword
arguments, for example, so no Go project has a `callKeywordArg` row, and
the rule for a keyword argument can't derive anything there. The
questions made from that rule would still have every caller of a function
looked up first, because `callKeywordArg` comes later in its body.

So a group without notes runs only the rules that can derive something
from the facts there are. `fittedTo` finds them, which leaves about 1,150
of 1,837 rewritten rules for a Go project. `FILLED_LATER` lists the
relations this package fills in while it answers questions, and the rules
that read those always stay in. When a relation that kept a rule out gets its
first row between two questions, the group closes, and the next one
starts with that rule back in and asks the earlier questions again.

Rewriting those rules and planning their joins takes about 20 ms, which
is more than every question about a small database costs. So the small
databases of one process share a program. When one has rows in a relation
that the last program left out, `fittedTo` builds a program that leaves
out only what is empty in both, and that one fits the next database more
often. A test file has a database for each test, and builds a few
programs in place of one per test.

After many databases the shared program leaves almost nothing out. That
would slow a large project down, so a database with
`ROWS_WORTH_A_PROGRAM` rows or more gets its own.

A group with notes keeps every rule. Its readers have to see that a
question looked in an empty relation: a cached answer depends on that
relation staying empty, and the TypeScript store loads a file because a
question waits for a fact in it.

### Files read while a question is open

An adapter that reads files while a question is open, as the TypeScript
store does, finds out which files the rules wait for by following the
notes from the question's own row. The demand relations also contain
what earlier questions waited for, and reading those files again would
make an answer depend on what was asked before it.

A note costs time on every row a rule derives, so a group makes them
only when somebody follows them: the ledger in the next section, or a
caller that called `keepNotes` before its first question.

## What a piece of work depended on

A cache that keeps one file's results after another file changes has
to know what those results were read from. `DependencyLedger` works
that out from the questions the work asked. An adapter registers it on
the database with `observeDemand` and runs each piece of work, one
file's discovery or one function's scan, inside `charging`.

Work depends on every value in the rows its questions led to: the
question's own row, the `wanted:` demand rows the on-demand rewrite
derives from it, the rows those ask for, and the answers. A question may
find some of these already there from an earlier one, so what it added
to the database says too little. The engine notes which row led to which
instead, as `@suss/datalog`'s DESIGN.md describes, and the ledger
follows those notes from the question's row.

Work also depends on what its questions looked for and didn't find.
Take `b.n` where nothing says yet that `b` is an import. The question
where `b.n` comes from reads that its object is `b`, looks for an import
of `b`, and derives nothing. When a later run finds `b` imported, the
question has to be asked again, although `b` is in none of its rows. So
a group with a ledger runs `notingLookups` of its program, which writes
`b` down. A run without a cache doesn't pay for those rows.

`askResolution` and `askResolutionUnder` tell the ledger where the notes
of each question start. The ledger reads the rows behind them once, when
the group closes or when the work is stored. A question asked a second
time starts from the same note. When a group closes, the ledger writes
down the keys behind each of its questions, and work that asks one of
them later is charged with those. It reads the rows question by question
for that, so it leaves out a question with more than 1,000 noted rows.
Such a question is asked again in the open group if some work needs it.

Every key a tree-sitter adapter writes starts with its file, so the
ledger keeps the values that are keys and drops names.

Three kinds of read go around the rules, and the adapter charges them
itself:

- Syntax read straight out of another file, such as the evaluator
  following an answer to its node. `noteKeyRead` charges that whole
  file.
- A key that goes on a summary without a question, such as the span of
  a method a scan followed. `touchKey` charges the key.
- A lookup in an index the run builds over every file, such as methods
  by name or a router's prefix. `noteLookup` records an id the next run
  can repeat and a description of what came back.
- A path looked up among the run's files that was not there, such as
  a pytest `conftest.py` above a test. `noteFileMissing` records it, and
  in the next run `replayChanges` checks whether that path is among the
  run's files. A file that was there is charged as syntax read.

`FactLog` stores, for every file, a digest of the rows each key appears
in: the rows the file emitted on its own, and the rows an adapter adds
once every file is in, such as Ruby's constant bindings. The next run
compares, and a key whose rows changed is a key whose facts changed,
even in a file nobody edited. When a file starts defining
`Api::V1::Status`, the binding row of every `Status` reference written
inside `Api::V1` changes, so the work that asked about one of those
references runs again. The other keys in a row are hashed without their
offsets, so an edit that shifts the rest of a file leaves the digest of
an untouched key alone. Work that used a key which moved has that key
among its own values, and is checked on it. An adapter may ask questions
before every joining row is in. The digests leave out what those
questions derived, because the rows of a group are not facts.

`EntryReuse` puts these together. A stored record is replayed when none
of its files changed, none of its keys' facts changed, and every lookup
it made comes back the same. A file's discovery record also needs the
walk records of the functions its units start from, because those
units' summaries carry what the walk placed on them.

`replayChanges` works out what changed. A file added since the entry was
stored counts as changed and has no record, so its work is done fresh.
A removed file counts as changed too, and every key it had counts as a
key whose facts changed. Once a file joins or leaves the set, an import
in a file nobody edited can resolve to another file, so the own rows of
every file are compared, not only the edited ones. A file whose own rows
changed that way counts as changed, so work that read its syntax runs
again.

A run can also leave out a file suss threw an error on, and the entry it
stores has no record of that file. `changesBetween` turns that into a
file that joined or left the set, in whichever direction it moved
between the two runs, before `replayChanges` looks at it.

One case is not seen: a derivation that joins through a base row and
uses a key only inside that join, so the key never appears in a
derived row. The rules cross files through `binds` and `imports` rows,
whose keys do appear in what they derive.

## Why rules and not a walker

Each rule describes one hop. The chains people write are longer: a
factory handing off to another factory, a closure three levels down
calling the argument, a barrel re-exporting a wrapper. The engine
composes the one-hop rules into those chains, so each of them resolves
without a rule of its own.

So when something comes back empty, suspect the facts before the rules.
On one production service, suss resolved 11 handlers and missed most of
what the template declared. The fix was one condition in fact
extraction, and the existing rules found the rest with no change.

## Changing a rule

Every rule composes with every other rule, so a change meant for one
construct also affects chains nobody had in mind.
`@suss/resolution-fuzz` generates four thousand fact bases, runs these
rules over each one, and compares the output against a committed
baseline. A rule change then shows up as a diff for a reviewer to read.
Run `npm run resolution:baseline` to accept the diff, and commit the
rewritten baseline with the rule.

The order of a rule's body decides where its demand comes from. The
on-demand rewrite passes demand down a body from the literals before
each derived one. In a rule for an answer relation, which has no demand
of its own, those literals can all be facts read from source, and then
the demand they produce comes from no question. The demand relations are
cleared when a group of questions closes, and the next evaluation
resumes from the facts added since, so those rows come back only while
the facts behind them are new. The first group to read a file sees
them, and every later group goes without.

The namespace-member rules of `wantedCallOriginPair` used to start at
`imports`:

```ts
const mod = await import("./reader.js");
mod.readFile(path);
```

Asking where `mod.readFile` comes from gave `readFile` from
`./reader.js` until the first clear after the file was read, and nothing
from then on. Those rules now start at `callOriginChain`, which only the
question fills. `resolutionProgram` refuses to build a program in which
a relation that is cleared can be derived from facts read from source
alone, and the error says which relation it is.

The same thing goes wrong the other way round, when a relation that
keeps its rows feeds one that is cleared. `callOriginChain` starts at
the question and passes demand on to `nameHop`. If the chain kept its
rows, asking about the same callee again after a clear, once the store
had read another file, would derive the chain's first row a second time,
which is no change, so the demand on `nameHop` would never come back and
the answer would miss the file. `queryFacts` therefore lists every
relation a question fills that a cleared relation reads, and the
answers the callers read are the only rows a closed group leaves behind.

One question can't be an option of another. The questions of a group
share their rows, and answers stay after the group, so a rule that reads
two questions gives its rows to whoever asks only one of them. Following
an app into a function taken out of an object used to be such an option.
A reader that didn't want those places got them whenever an earlier one
had asked for them. A question that goes further than another therefore
has relations and answers of its own. Two questions can fill the same
answer when both fill it by the same rules, and a test checks that for
every answer.

The order also decides what a new fact costs. A group keeps its demand,
so the facts of every file read later are joined with it. The rule for
a method called off an object, `client.get(o)`, used to read
`holdsProperty` before `refersToObject`. For each property in a new
file it then went through every read of that name in the project, and
looked up last whether the two are about the same object. With
`refersToObject` first, it goes from the receiver to its object and
looks the property up there. So put a literal that shares a value
before one that shares only a name.

## What is not modelled

**A handler passed as one property of a config.**
`make({ body: handler })`, where the factory reads `opts.body`, does not
resolve. A rule for it was tried and taken back out. A wrapper often
reads several callbacks off the same config object. The rule made each
of them a candidate for the whole call, and the ambiguity that produced
nulled out handlers that used to resolve. Deciding which property is the
handler needs information the structure does not give: either "the only
property that gets called", which needs negation, or a pack that
declares which property it is. Until one of those exists, this pattern
stays unresolved on purpose.

**An element of an array.** No fact records what an array contains, so
`all[0]` has nothing to step to.

**Which write a read sees, for a whole name.** Every adapter states what
a local has at each read, as described under "What a name has at each
read". One answer for a whole name is left for a Ruby constant and for a
Python module's name when another file imports it. A name
written twice in a module's own statement list does resolve that way.
Those statements run once each, top to bottom, so anything importing the
name gets the last write, and the adapter records that with
`endsHolding`. A write
inside a branch, a loop or a function body is different. For those the
adapter records `mayHold` once per write, and the rules step the name to
every one of them. A caller that can use several values gets them all,
and a caller that needs one value gets none.

The adapter picks the write, instead of a rule, because of cost.
Ordering writes inside the rules means asking which writes have no later
write. Negation can say that in one line, but this evaluator throws away
its last fixpoint and starts over whenever a rule set uses negation. The
store evaluates after every wave of facts, so one negated rule turned a
66 second run on the Saleor dashboard into one that had not finished
after ten minutes. The on-demand rewrite refuses negation before it gets
that far, because a relation derived only where somebody asked is
smaller than the relation `not p(x)` was written against. Every adapter
already knows source order.

`writesAllStated` makes stepping to each write safe, and it comes from
the same trade. Some writes leave the adapter with no value to record: a
loop target, an `except ... as` or a `catch` variable, `count += 1`, and
a parameter, whose value comes from
the caller and may or may not have been replaced by a later write when a
read runs. The recorded writes are then not the whole set, and stepping
to them would say a name is one of two things when it could be a third.
A rule would need `not writesUnstated(x)` to express that, so the
adapter records the positive side instead, and the rule joins on it.

The adapter supplies what it read: the values in source order, and a
description of its grammar. `writesRunInOrder` walks the scope with that
description and returns whether the writes run once each in the order
they are written. `valueLeftByWrites` picks the value the name comes
down to. Both decisions are written once, in this package, for every
language.

A description lists four things: how a bare name is spelled, which node
types open a body that runs later than the statements around it, how to
enumerate a node's children, and which spellings of a name are reads
and not writes or declarations. The walk itself never touches a parser,
so a Python `def` and a Ruby block are the same case to it.

**Ambiguity is the caller's problem.** When the rules reach two
different functions, the store returns nothing, because picking one
would make the answer depend on the order the facts arrived in.
