# How the Ruby adapter reads a project

`@suss/adapter-ruby` reads a Ruby project and writes a summary for each unit it discovers. The sections below describe how it decides what each unit does and where it stops reading. The [README](./README.md) explains what the package is for.

## What an action responds with

A controller action gets one branch for each path that sends a response. An action that renders `:created` in one arm of an `if` and `:unprocessable_entity` in the other reports both statuses, each under the condition that leads to it.

The pack lists the calls that send a response, in `responseStatusCalls` on the `controllerActions` pattern. Each entry gives the name of a call the library lets an action make with no receiver, and where that call takes its status: as a keyword, or at a positional index. When a call is written with both, the keyword wins. An entry can also give the status the call sends when the action writes none. That is how Rails' `redirect_to` reports 302 while `render` reports the controller default. `statusCodeNames` on the same pattern maps each status name the library accepts in place of a number to that number. For Rails this is Rack's symbol table. This package contains no call names and no status names of its own.

The walk passes every response call to the shared path engine as a terminal, and the statement containing the call ends its path, because Rails raises on a second render. So a response call after one that already ran is not reported. A path that reaches the end of the body, or ends in a bare `return`, is the implicit render.

An action can also set the status before it responds, with `response.status = 404` or `self.status = :created`. The pack lists these setters in `statusWrites`, each as the receiver and the attribute. The receiver is `self` or a call with no receiver, so a local variable named `response` doesn't count.

Each assignment goes to the path engine as a mark. A `render` that writes no status, a bare `return` and the end of the body send the status of the last mark on their path, read the same way as a status argument. A response call with a status of its own, such as `head :no_content` or `redirect_to`, keeps it. A status set inside a helper the action calls isn't read yet.

Each branch records its own `statusCodeReading`, and the pattern's `defaultStatusCode` gives the library default. `assembleSummary` combines the two the same way it does for a status a Flask route returns in a tuple:

- When the call writes no status, the branch has no reading, and the summary reports the call's own default, or the pattern's default when the call has none.
- A status argument goes through the shared value evaluator. A number, a status name, and a local variable whose value settles on either one all give the same result.
- When a status argument does not settle on a number, as with `params[:code]` or a name the pack does not declare, the branch reports no status and gets one gap recording why. The other branches are unaffected.

An entry can also say which keyword gives the JSON body, `json` for Rails' `render json:`, and which methods serialize a value without changing it, such as `to_json`. The adapter reads that keyword's value through the evaluator, so a hash built in a local variable or returned by a project method gives the same body as one written in place. A hash becomes a record with the keys it writes, and a literal value stays a literal. An array becomes an array. Anything else, such as a model, a serializer object or a string that is already JSON text, leaves the body unread, and the summary reports it as `null`. The checker treats a `null` body as unknown, so an unread body never looks like one that lacks a field. A serializer method called with arguments, as in `as_json(only: [:id])`, also leaves the body unread, since the arguments change which keys come out.

A branch also lists the calls made on the way to it, and the database work, environment reads and prints a pack recognized there. `firesOn` from `@suss/extractor` decides each one from the conditions around the call, the line its statement starts on, and where the branch's terminal is. A call after `return head :not_found unless item` stays off that branch. A call later in an `each` block that also contains the terminal stays on it, since an earlier pass may have run it, and so does a call in an `ensure` around the terminal. The Python and TypeScript adapters use the same test. The extractor's DESIGN.md has the rules.

## What runs around an action

A pack lists the class-level calls that run one of a controller's own methods ahead of its actions, in `filters` on the `controllerActions` pattern. Each entry gives the call's name and where the call takes the method: a leading symbol, or a `with:` keyword. It also records whether the library runs the method only after the action raised, which call removes the filter again, and which keywords limit it to some of the actions. In Rails those are `before_action`, `rescue_from`, `skip_before_action`, `only:` and `except:`. None of those words appear in this package.

The adapter reads filters from the class body and from the body of every ancestor, most distant first, because that is the order the library runs them in. The filter's method is looked up the way Ruby looks up any method. A filter declared and defined on a base class therefore applies to every controller that inherits it, and is read once, in the file where it is written. A controller that includes a gem module has that module ahead of its base classes in the lookup, and the run cannot see what the module defines. The project registered the filter by name, so the lookup passes over the unread module and takes the project's own method.

A filter whose method the lookup finds nowhere in the project, such as Devise's `authenticate_user!`, still runs around the actions it covers. Each of those actions records it, in its place in the chain, under the method's name and the file the declaration is written in. No summary has that name, so the checker treats the filter as one it could not read, and it does not claim that an action never sends a failure the filter may send.

A class method can declare a filter or remove one, and controllers call it from their class bodies. `filterCalls.ts` turns a controller's class bodies into the list of filter calls Ruby would make, in order. When a class body calls a method the class or an ancestor defines on the class, it reads that method's body with the call's arguments bound to its parameters, and a class method called from there is read the same way. `**options`, `*names`, `...` and `super` pass their arguments on. A test on a parameter, such as `if only` or `return unless only`, is settled by what the call passed. A method that never reaches a filter call isn't read any further.

Three things can stop it: a method that calls itself, a `send` of a name that isn't known, and a body the values don't settle. Every filter declared so far may then have changed. A skip or a declaration written under a condition may not run, and one whose `only:` can't be read may be for any action. In all of these the filter stays on the action and its reference gets `mayNotRun` with the reason, which quotes the condition, so composition gives the filter's responses a low confidence. `filterCoverage.ts` works out which actions a filter covers after a skip, and which of them are in doubt. An action that a partly read list is sure to have isn't in doubt: `only: [:show, *ADDED]` covers `show` whatever `ADDED` is.

A call written in the block of `with_options` gets that call's options under its own. `optionBlocks.ts` adds them before anything else reads the call.

`if:` and `unless:` test each request before Rails runs the filter, and `filterConditions.ts` reads them. They go on the action's reference as `conditions`, and composition puts them in front of the filter's own. A skip adds the opposite of its conditions to the filter, for every action it doesn't take the filter off.

| Written | Read as |
|---|---|
| `if: :signed_in?` | the call `signed_in?` |
| `if: -> { signed_in? && local? }`, `proc { ... }`, `Proc.new { ... }`, or a name for one | the expression, as the condition of an `if` |
| `if: ->(c) { c.signed_in? }`, `-> { it.signed_in? }` | the same without the controller, so `signed_in?` |
| `if: -> do ... end` with several statements | the statements as text |
| `if: [:signed_in?, -> { local? }]` | both, and under `unless:` the opposite of each |
| `if: nil` | nothing, and a skip that passes it leaves the filter in place |
| `if: "signed_in?"` | the text. Rails 5.2 stopped taking a string, and raises |
| `if: method(:signed_in?)`, `if: Checks.new`, options that aren't written out | not read, so the filter may not run |

A test of `action_name` or `params[:action]` has one answer for each action, so it's worked out per action. `unless: -> { action_name == "show" }` takes the filter off `show` and leaves no condition on the others, and `action_name != "show" && signed_in?` leaves `signed_in?`. A symbol whose method does nothing else is read the same way. Rails gives the name as a string, and Ruby never takes a string and a symbol for equal, so a test that compares `action_name` with a symbol stays a condition.

A model call in an action can raise an exception the library turns into a status, such as `RecordNotFound` into 404. When a `rescue_from` covers that exception or one of its ancestors, the action gets a throw instead of the library's status, and the handler's response is composed in beside it.

A `raise` written in an action or a filter ends its path the same way. `raise Denied`, `raise Denied, "why"` and `raise Denied.new("why")` raise `Denied`, and a message alone raises `RuntimeError`. A raise that a `begin ... rescue` or a method-level `rescue` in the same method catches goes on in the clause, and the path engine already walks that, so it is left out. Whichever `rescue` it is, the adapter does not check the classes the clause lists.

A raise of what a `rescue` caught raises one of the classes the clause lists. `raise e` after `rescue Timeout::Error, *NETWORK_ERRORS => e` ends its path once for `Timeout::Error` and once for each class in the array, and `raise $!` and `raise e.class, "why"` in the clause do the same. The facts follow `e` to a raise after the clause, such as `error = e` and later `raise error`. When the clause writes `e` again, as in `e = Wrapped.new(e)`, the raise gets no class, and a class in the list the run can't read adds one more ending with no class.

The error a `rescue StandardError => e` caught may be a `Gone` or an `ArgumentError`, so the throw for `raise e` says its class is `StandardError` or one under it (`mayBeSubclass`). A handler for `StandardError` surely catches it. A handler for `Gone`, whose parents include `StandardError`, may catch it, and the outcome that handler sends gets `catchUncertain`. A handler for a class whose parents the run didn't read may catch it only when that unread parent may inherit from the class the clause lists. By the gem assumption below, that's true for one of Ruby's own classes, and for a library's class when the unread parent comes from the same library. `mayBeSubclass` is then `"any"`. For a project class it's `"read"`. A `raise Gone` builds a `Gone`, and its throw is exactly that class.

The throw records the exception's ancestry, so composition can pick the handler that catches it (`exceptionClasses.ts`). A class the project defines is read from the ancestries of every class the run defines, wherever it's written. That includes one nested in its namespace's file, such as `Billing::LimitReached` written in `billing.rb`, and one in a file its name doesn't lead to, such as `Shop::NotPermittedError` in `lib/exceptions.rb`. Ruby's own exception classes are listed in the adapter, and a library's come from `libraryExceptions` on the pack, which for Rails covers the ActionController and ActiveRecord exceptions and the status `rescue_responses` gives each. A class none of those know is one the run did not read. The throw then says the ancestry is incomplete, and lists only `Exception`.

Each handler's reference lists the classes it is registered for, resolved the same way, and the handlers come in the order Rails tries them, last declared first. A handler registered for one of Ruby's own classes, a class a pack lists or a class the run did not read says a class the run did not read may inherit from one of its classes. One registered only for project classes does not. One registered with a class the run cannot read, such as `rescue_from(*NETWORK_ERRORS, with: :unavailable)`, may catch any throw. When nothing rescues a raise and the library has a status for its class, the path responds with that status, as it does for a model call.

The assumption behind this is the gem assumption: a gem's class inherits from Ruby's classes and from classes of its own library, never from the application's or from another library's. A library is the top constant of a class's name, `Faraday` for `Faraday::ConnectionFailed`. A raise of an unread `Gatekeeper::AccessDenied` may reach a handler for `StandardError` or for another `Gatekeeper` class, and not one for `ActiveRecord::RecordNotFound`. The rule widens toward the same root: a gem that reopens `Faraday` and defines a class in it counts as Faraday's library, so a handler for a Faraday class may catch it. Without the assumption, a `raise Gatekeeper::AccessDenied` from a gem could reach every handler declared after the one for `Gatekeeper::AccessDenied`, and each route would list every status they send. Composition reads the libraries from each class's record (`subclassesFrom` and `unreadFrom`) and takes them off the summary.

Some filters have no method, because the library makes the check itself. A pack declares one with `methodFrom: "library"` and gives the status in `rejectsWith`. Rails' `http_basic_authenticate_with` is one, with 401. Its unit has two branches, one that sends that status and one that passes the request on. A library can also have a call that makes the same kind of check wherever it is written, such as `authenticate_or_request_with_http_token`. A pack sets `checksTheRequest` on that entry of `responseStatusCalls`, and the adapter reads the call as it reads a helper that responds on some of its paths.

Each filter method becomes a `middleware` unit with no boundary. A path through it that writes a response ends the request. Every other path passes the request on, and the unit records those paths as `delegate` branches. `composeWrappers` in `@suss/extractor` folds the unit into each action that uses the filter. The action then reports the filter's 401 under the filter's condition, and its own outcomes under the negation of that condition.

A pack can declare a call whose block responds once per request format, in `formatSwitch`, which for Rails is `respond_to`. Each call on the block's parameter is an arm, and the arms lower as an `elsif` chain. `format.json { render json: x, status: :created }` is a branch under the condition `format.json`, and every arm after it states `format.json` false. A call written in one arm then isn't an effect of another arm's response. The action's effects, its filters' effects and the helpers that respond on some paths are all read with the same arms. The pack lists the names of the format that accepts every request, Rails' `any` and its alias `all`. A call to one of them with no formats is the catch-all, which runs when no other arm matched. One that lists formats, `format.any(:html, :atom)` or `format.any(*formats)`, is an arm like `format.json`, with the call as written for its condition. With no catch-all, a request no arm accepts makes the library raise, and that path ends without a response. A block that contains anything besides those arms is read the old way, as a block that may run.

A project method that responds on every path counts as a response at the call, one hop deep. When its status is a parameter, the status the call passes is read in, so `respond_with_error(404)` sends 404 even though the method itself writes `status: code`.

A `raise` in a method the action calls, or in one that method calls, is read the same way when the run has a controller pack. The reached method's summary has a throw for each raise that leaves it, with the class's ancestry and the status the library sends for it, and the action gets that throw at its call. Composition then settles it against the action's own handlers: Rails' status where none catches it, and the handler's response where one does. The extractor's DESIGN.md describes that step under "The throws of the functions a unit calls". A raise of a class with no status the library sends counts only on an action with a handler for that class or one it inherits from.

Some calls rescue part of what their block raises and don't raise it again. A pack lists them in `suppressingCalls`, each a method name and the classes it rescues, or `"arguments"` for a call that takes its classes as arguments. ActiveRecord's pack lists `transaction`, `with_lock` and the other calls that run their block in a transaction, with `ActiveRecord::Rollback`. The adapter lists ActiveSupport's `suppress(KeyError) { ... }` itself, in the same form, because ActiveSupport reaches an app through other gems and packs load from the gems the app lists. The run states the list as facts, and the handler walk and the lowering both ask one reader about them. The handler walk reads such a call as a handler around its block, so a raise in the block, or in a method the block calls, gets the same class matching as a `rescue` does. A `raise ActiveRecord::Rollback` inside `Order.transaction do ... end` then reaches no `rescue_from`. The lowering doesn't walk it into a `rescue` around the call either, since the call surely stops it first. A raise the call may stop but isn't sure to, because the run can't read the raise's class or the gem's version, goes on into those rescues, and a raise of a class the call doesn't rescue goes straight to them.

The lowering reads the call as a try with an empty handler, so the code after it runs on the paths where the block raised as well. A raise the call may stop goes into that handler with the tests it was under, as a raise goes into a `rescue`, and skips the rest of the block. So in `raise ActiveRecord::Rollback unless ok` inside the block, followed by `return unless ok` after the call, the path from the raise and the path past it join after the call, and the later test of `ok` splits them again without reading `ok` both ways on one path. A call a pack lists runs its block once, and the block's statements are the try's own. One the pack says runs it `"sometimes"`, such as `find_or_create_by`, which skips the block when it finds a record, puts the try under an `if` whose test the run can't read, `<call> runs its block`, with no else. The try gets the handler only when the block has a raise the call may stop: a class it rescues or one under it, or a class the run can't read, matched the way a handler matches a throw. Otherwise a raise in the block leaves the method as well. A raise in a project method the block calls stops at the call through composition, but it doesn't give the code after the call a catch path, since the run doesn't know what a method raises until its summary is built. A call that settles to a method the project defines is read as that method, whatever its name. Such a method counts as a suppressing call when every place it runs its block is inside one: a `yield`, a call of the block parameter (`block.call`, `block.()`, `block[]`, `block.yield`), or the block handed on as `&block`, `&` or `...`. The facts state each of those places with the calls around it, and the reader finds the methods one hop at a time, so a method that runs its block inside such a method counts too. Since a project method may run its block more than once, its block stays a loop inside the try. A bare `super` hands the block on as well, and isn't read.

An entry may apply from a version of a gem, as `find_or_create_by` does from `activerecord` 7.2. The run reads the version from the `Gemfile.lock` in the project root, the same file the CLI reads the app's gems from, and the cache key has the locked version of each gem a `from` field mentions. Before that version the run states no fact for the entry. When the version can't be read, the fact has the reason, and the handler the call makes may not see the raise: its `CaughtBy` has `thrown: "may"` and the reason. The raise leaves marked as one a handler may catch, and the extractor puts the reason on the outcome as low confidence. The reason stops at the summary where the call is. A route that calls a helper with the call in it gets the uncertain outcome without the reason, because helper raises are worked out without the path they took.

## The files a loop loads

```ruby
Dir[Rails.root.join("config/routes/*.rb")].sort.each do |file|
  next if File.basename(file).start_with?("_")
  instance_eval(File.read(file))
end
```

`loadedFiles.ts` works out which files such a call runs. `TimesRun` in `@suss/values` gives the values that `file` has each time the loop runs, without the times that `next if` skips. `values/folderRows.ts` has what `Dir`, `Pathname` and `File` return, and lists the folder with `folderFilesFrom`. When one of the paths can't be read, the call has no list of files at all. A list that lacks a file would make a route look like it's missing.

A pack asks for this on a file it reads by itself, as the Rails pack does with `config/routes.rb`. `moduleOpsForFile` takes a `FolderSetting`, which says where `Rails.root` is and which folder `draw(:admin)` looks in. The route table then asks a call for `filesRun()` and reads those files in the scope the call is in. A file that the run walks anyway doesn't need it, because the adapter reads every Ruby file of the project whether something loads it or not.

The routes of an action are now an answer that can change without a change to the controller. When the routing listed a folder, `actionRoutes.ts` keeps the answer for each action with the controller's record, and the next run asks again. `routingReads` gives the folders to the run, so the unchanged-run check sees a file that was added.

## The method behind a field

Most fields in a graphql-ruby schema get their value from a method. A summary should report that a field has no method behind it only when the adapter looked for one and found none.

graphql-ruby calls a field's method with `public_send`, so the method can be defined anywhere in the class's ancestry. `ancestry.ts` walks that chain. It looks each ancestor up among the classes the run's files declare, through the `rbConstantName` facts, and turns a constant into a path under the pack's `root` only for a class no file in the run declares. A plain field gets its value from a method of the same name somewhere along the chain, or from the method its `resolver_method:` keyword gives. A wired field gets its value from the `resolve` method somewhere along the wired class's chain. graphql-ruby decides which method name a wired class uses and which keyword picks a type's own method, so the pack declares them, in `resolverMethodName` and in its `fields` declaration. That declaration is a `subclassOf` match `@suss/recognize` reads: it says which classes are object types, which calls in their bodies are fields, what each field and its type are called, and which keyword wires a field to another class. The adapter reads each field's contract, the wired class and the method behind it from the call the reader hands back. The pack also declares where a project's chain ends. `ancestryRootClassNames` lists the library's own root classes, and when the walk reaches one it has passed every class the project defined.

A `mutation:` or `resolver:` value is settled the way a call's receiver is. The rules in `@suss/resolution` follow it through the constant bindings, and through a constant the project assigns it to, to the class it comes to. A class kept in an engine or a pack directory outside `root` is then read like any other. When the rules settle nothing, as for a class the run never read, the value's candidate names go through the ancestry lookup above, which ends at the path convention.

A bare superclass name is looked up the way Ruby does it: each level of the enclosing nesting, innermost first, then the top level. In `module Api; class UsersController < ApplicationController`, the superclass is `Api::ApplicationController` when any file, this one included, defines it, and `ApplicationController` otherwise. When no file defines any of the candidates, the chain keeps the bare name as an unread ancestor. A configured base class with no file of its own still matches by the name the project wrote.

A module passed to `include` or `prepend` is looked up the same way. Inside `module Admin; class ReportsController`, `include Pagination` tries `Admin::ReportsController::Pagination`, then `Admin::Pagination`, then `Pagination`, and takes the first one the run defines. A top-level concern is found from inside a namespaced class, and a module of the same name nested closer to the class takes precedence, as in Ruby. A module already in the chain the walk is building is skipped, because Ruby rejects a cyclic include.

The walk produces the same order Ruby does. Ruby builds a class's ancestors as each `include` runs. It works out the included module's own chain first and inserts that chain as a unit. It skips anything already among the ancestors, and it never moves a module that an earlier include or the superclass already placed. Two concerns that share a base give `[C, B, A, Base]`, with `Base` after both concerns. A base that the superclass already mixes in stays after the superclass. To match, the walk builds the superclass chain first and checks every later step against what is already there. It expands each sibling include separately, instead of descending into it with the set the siblings share. `include A, B` mixes in B before A, while `include A` followed by `include B` puts B first, so the walk reads the calls in source order and reads the arguments of a single call backwards.

The tests cover this. The order was also compared against `Module#ancestors` in a running Ruby process for these cases: a diamond, a three-way diamond, a diamond that crosses a superclass boundary, `prepend`, `include` with several arguments, a module included twice, and a nested module chain.

The same walk builds the declared contract, starting from the most distant ancestor, so a mutation picks up the `argument` declarations it inherits from a base mutation.

The summary then reports one of three things:

- When the walk finds a method, `bodyContent` comes from that method's body. Nothing in the body matches a pattern this pack looks for, so the extractor falls back to its own sentence saying the summary does not describe what the field does.
- When the walk reads the field's whole ancestry and does not find a method, `bodyContent` stays `"absent"` and the summary keeps its sentence saying the field has no body. That is correct for such a field, because the library gets its value by reading the attribute off the object the field was resolved against.
- When the walk stops early, `bodyContent` stays unset and the summary gets one sentence saying what stopped it. The walk stops at an ancestor whose file the naming convention cannot find, at a `define_method` call that defines the name being looked for, or at a wiring value that is not a constant path. `bodyContent` stays unset because the extractor writes its own sentence from that field, and any value would be a claim the adapter cannot back. The walk does not read `method_missing` either.

An ancestor the adapter could not open ends the search, even when a method further along would match. Ruby would call whatever that ancestor defines, so a method found past it is not known to be the one that runs. Reporting it would make a confident claim that may be wrong, where the adapter should say nothing.

A `define_method` call stops the search only for the names it defines. The adapter does not match the call's argument against fixed patterns. Instead it emits facts as it walks a class body, and the lookup joins them:

```
definesMethodFrom  order.rb:0-120     order.rb:64-67
elementOf          order.rb:40-90#key  order.rb#KEYS
```

`definesMethodFrom` records that the class defines a method whose name is whatever the expression at `order.rb:64-67` evaluates to. `elementOf` records that the block at `order.rb:40-90` gives its variable `key` one element of `KEYS` each time it runs. `elementPartOf` does the same for a variable given one part of each element, and `positionOf` for the position `each_with_index` gives. The lookup takes the loops inside the class whose block covers the name. The name and each loop's collection then go through the value evaluator that also works out route paths. It follows names and constants across the whole run, so it gets the same answer whether the name is a literal symbol, a constant another file defines, a list a project method returns, or an interpolated symbol built from a loop's element.

The name the evaluator settles on goes back into the facts as `declaresName`. One shared rule adds it to `wantedDeclaredName` next to the names written with `def`. A caller asking which methods a class declares gets the dynamically defined ones too, with no special handling.

The adapter recognizes Ruby's own `each`, `each_with_index` and `map` as loops without a pack, the same way it recognizes `ENV`, because they belong to `Enumerable` and not to a library. A block that takes each element apart, as `|name, value|` and `|(name, value)|` do, gets an `elementPartOf` row for each variable, with the part's position. A hash's elements are its key and value pairs, so `FIELDS.each { |name, type| define_method(name) { ... } }` defines one method for each key, the same way a block over a list of symbols does.

When only part of a name settles, as in `"category_#{filter}"` with nothing known about `filter`, the adapter keeps a pattern built from the literal parts. A lookup for a name that does not match any pattern continues up the ancestry. A lookup for a name that matches stops at the class, since the loop may be defining it. When a `define_method` name settles on nothing at all, such as a bare variable or a call nothing binds, the class stops every lookup.

The section below on what a field resolves to says how the method's paths become the field's transitions. A field's location stays where the field is declared and does not move to a resolver method in another file, so the path and line numbers on a summary keep pointing at the same place.

The walk does not discover a `field` declared on a base object type on that type's subclasses. Doing so would change which units exist, where this walk only changes what each unit reports about itself, so it is left out on purpose and belongs to separate work.

## The hooks a wired class runs before resolve

graphql-ruby runs `ready?`, then `authorized?`, then `resolve` on a wired class, and either hook can stop the field. The pack lists the hooks in `resolverHooks`, in the order the library runs them, and says whether the library reads a list's first element as a hook's answer.

`resolverHooks.ts` looks each hook up in the wired class's ancestry with the same lookup the resolver method uses. A definition that calls `super` runs the next definition along the ancestry as well, so the lookup goes on from there until a definition does not call `super` or the chain reaches the library's root. Each definition that runs becomes a unit of kind `middleware`, and the walk starts from it the way it starts from a field's method. A hook in a concern that two hundred mutations include is one unit. The field lists the hooks as wrappers, the way a controller action lists its `before_action` filters, and composition adds each hook's stopping paths to the field's transitions.

A hook's paths come from the same path engine a controller filter's do:

- A path that raises ends in a `throw`, with the class the raise writes.
- A path that returns `false` or `nil`, or `false, payload` or `[false, payload]` when the pack says the library reads a list's head, stops the field, and `resolve` never runs. With a payload it ends in a `return` of the payload's shape. Without one it ends in a `throw` of the class the pack's `refusalRaises` gives for that hook, or else in a `return` of null. A `return` with no value returns nil, and so does a hook with nothing in its body.
- Every other path ends in a `delegate`, which composition leaves off the field because the field's own transition already says what happens next. That includes a path whose answer is worked out at run time.

An unread ancestor in front of every project definition of a hook is usually a gem's module that defines none, so the lookup says nothing about it. When the project does define the hook past an unread ancestor, or a `define_method` may define it, the field gets one sentence saying whether a hook runs was not settled.

## What a field resolves to

`graphqlOutput.ts` gives the method behind a field one branch for each path the path engine finds through it. A raise ends in a `throw`. Every other ending is a `return`, and its value starts from the field's declared type.

The declared type is read the way the contract's return type is, from the field's own type and `null:` keyword, or else the wired class's `type` call and `null` call. The pack says which keyword means null and what the defaults are, and a field whose pack says nothing about null gets no null in its output. The object type behind a named type is found the way a wired class is, and its `field` calls become a record in the summary's `definitions`, keyed by the type's GraphQL name, which the ref's `def` points at. Only that one type is read. A type it refers to stays a ref with no definition, since reading every type a schema reaches would put most of the schema on every field's summary. A wrapper the pack declares, such as `connection_type`, becomes a ref to the type the library generates, and the generated types and the library types they use go into `definitions` too.

The contract keeps the shape a contract read from SDL writes: no null, and refs by name alone. `contractShapeOf` derives it from the output, so the two cannot disagree about which type a field returns.

Each ending's value is then read from the code. The evaluator gives the shape of what the path returns, and the declared type fills in every part it leaves unread: a model a query returns is unread and takes the declared type whole, and a hash the code builds keeps its keys, each filled from the declared record. `nil` stays null. A path that runs off the end of one of the method's own `rescue` clauses ends on that clause's last expression, so a resolver that rescues to `nil` has a null ending under the catch beside the one its body gives.

An ending that can return an instance of one of the pack's `returnedErrorClassNames` gets a `throw` of that class beside its `return`, or in place of it when every value it can return is an error. `possibleValueNodes` in the evaluator lists those values from one-hop facts: what the ending's expression is written as, a conditional's arms from `conditionalBranch`, and the values a project method returns from `returnsValue`, at most four conditionals deep.

## What a body lowers to

The adapter lowers a method body into the statement form that the shared path engine in `@suss/extractor` walks. The Python and TypeScript adapters use the same engine. The engine is generic over the type each language uses for a condition and never looks inside one, so enumerating the paths and negating an earlier arm happen once, in the engine, and are not written again here.

| Ruby | Lowers to |
| --- | --- |
| `if` / `elsif` / `else` | one `if` per test, with the elsif chain nested into the else arm |
| `unless` | the same `if`, with the two arms swapped, so a body that runs when the test fails is recorded that way |
| `render :gone if expired?` and the `unless` spelling of it | one `if` with a single arm, on whichever side of the test the modifier puts it |
| `while`, `until`, `for`, and the modifier spellings `read while more?` and `read until done?` | `loop` |
| a call with a `do` block, such as `items.each do \|i\|` | `loop`, because the block runs once per iteration |
| `begin` with clauses, and the body of a method or a block with clauses of its own | `try`, with one handler per `rescue`, `else` as the else body and `ensure` as the cleanup |
| `find rescue render_missing` | `try` with one handler |
| `case` / `when` / `else` | `switch`, one group per `when` that never falls into the next, with `else` as the default group |
| `case` with no subject | one `if` per `when`, nested the way an elsif chain is, since each arm tests a condition of its own in order |
| `case` / `in` | `switch`, where an arm that binds a bare name with no guard is the default group. With no default, a value no arm matches raises, so that path ends |
| `res = case method ...`, `x = if ...` | the branch itself, since one arm runs the same as when it is written as a statement |
| `return`, `raise`, `break`, `next` | `exit` |
| `retry` | `exit`, since it runs the body of its `begin` again, and the ways out of that body are read there |
| `x = read or return missing`, and any other exit inside an expression | an `if` for each operator or ternary the exit is under, in the list before the statement itself |
| anything else | `opaque` |

Ruby lets a `return`, a `raise` or a call that responds be part of an expression, so a caller that asks for the ways out of a body sets `endings`, and the lowering then reads each expression that has one in the order Ruby evaluates it. `found = read or return head(:not_found)` becomes an `if` on `found = read` whose else arm leaves. A statement whose expression leaves on every path, as `render(...) and return` does, ends there. A caller that only asks under which conditions its calls run leaves `endings` out, because a call on the left of an `or` runs whichever side the path goes on from.

A `when` arm's condition compares the case's subject with each of its patterns, so `when :put, :patch` under `case method` reads `method == :put || method == :patch`, one comparison per pattern. `when` compares with `===`, which for a literal is `==`. A range of numbers, a constant or a response class becomes the comparison it means, as [What a condition tests](#what-a-condition-tests) describes. Any other class, a regex or a name suss can't resolve compares in a way the condition vocabulary cannot say, so that pattern stays opaque and quotes the source, `Integer === value`. An `in` arm reads the same, with a pattern other than a literal quoted as `value in {status: 200}`, and its guard joined on with `&&`. `paths/caseArms.ts` reads an arm once for the lowering, which writes the text, and for `predicateOf`, which writes the comparison.

Three things differ from Python, and they are why Ruby has its own lowering instead of sharing one:

- **`raise` is an ordinary method call.** The adapter recognises a throw by the call's name, since there is no keyword node to match. A bare `raise` parses as an identifier. It ends its path, and it isn't an outcome of its own, because it raises again what its `rescue` caught.
- **A `return` inside a `do` block returns from the method**, so the scan for returns goes into `do` blocks. A lambda keeps its own `return`, so the scan does not go into a lambda.
- **A method returns its last expression** without a `return`. Python has no equivalent.

### Keying anything on a node

tree-sitter hands back a fresh wrapper object every time a child is read, so two reads of one node are never `===` and a plain `Set` or `Map` keyed on a node matches nothing. Use `NodeSet` and `NodeMap`, which key on the node id. `npm run check:style` fails a build that keys either on a node.

### Asking the rules once for a file

Each question to `@suss/resolution` runs the rules over every fact the project emitted. A question costs about the same whether it covers one key or a thousand. Asking key by key runs the rules again for every key, and on a large Rails app that took almost the whole extraction time.

So code with many nodes to ask about asks about them together, through `askWrittenValues` in `values/evaluator.ts`. The client walk in `clientCalls.ts` does this before it hands any call to a pack's request hooks. It asks one question covering every call receiver in every method of the file. `storageEffects` and the environment reader batch the same way, one method at a time: one question for the receivers of every storage chain in a body, and one for every callee key in it. No check enforces this, because code that asks per site gets the same answer, only slower.

### Where a local goes

`usesOf` in `facts/resolve.ts` asks the shared `passedOn` rules whether a local leaves its method. The Python and TypeScript readers ask it before recording a route or a mount on an app a function builds. No Ruby reader records either on a local: Rails draws routes and `mount` on a constant's route set, and a controller action or a GraphQL field is read off its class. The facts are stated anyway, so a Rack or Sinatra pack can ask the same question.

Beyond the facts every value gets, the adapter states:

- a block's last expression as what the block returns, and `yield x` as `yieldsValue`
- the branches of `c ? a : b`, of `c && a`, and of an `if`, `unless`, `case`, `case ... in` or `begin` used as a value as `conditionalBranch`, with the last expression of each `rescue` clause as one more branch
- `h[k] = x`, `apps << x`, a hash entry under a computed key and `foo(&x)` as `holdsUnderKey`
- a lambda's or a block's parameter default as `paramDefault`
- a write to a global, a class variable or a setter no store collects as an unplaced `storesProperty`

Ruby runs `app.x` as a method call, even with no parentheses, so reading a part of an app counts as calling the method `x` on it. For a dropped app, `serve(app.to_app)` therefore keeps a mount or route only because `to_app` is not a method the pack registers with, and not because the part was passed on. A pack that registered with a method returning part of the app would have the app counted as staying put, and would need the method's result followed the way the TypeScript adapter follows one.

## Which scope a name belongs to

Ruby has no local declarations. Assigning a name anywhere in a method body makes it a local of that method, including inside an `if`, a `case` or a `begin`, and the local is gone once the method returns. A name first assigned inside a block is different in Ruby: it is local to the block. The adapter does not make that distinction. It keys a name a block assigns on the enclosing method, unless the block declares the name as a parameter, so a block-local name and a method local of the same name are treated as one. A name fact is keyed on its scope instead of on its file:

| Where the name is written | Key |
| --- | --- |
| a method's parameter, or any name its body assigns | `<method node>#<name>` |
| a block's parameter | `<block node>#<name>` |
| a name assigned at the top of a file, and any constant | `<file>#<name>` |
| a local that one plain assignment gives its value | the key of that value |

In `user = User.find(id)`, a read of `user` has the key of the call. The rules then have one step less to follow for each read, and there's no `binds` for `user`. `localWithValue` gives the local that a value's key belongs to, since a pack may ask how something is written, and there `user` is still a name. Another name for a name keeps a key of its own, as in `kept = user` or `klass = User`, because a summary may show what the source calls the value. `suss ask why` shows the step through every local, so its session keeps a key and a `binds` for each of them (`keepEveryName`).

Two methods in one file that both assign `query` have two separate names. Keying both on the file would give the rules one name with every value from both methods, and the rules refuse to settle a name like that. Only a name at the top level of a file is recorded as something another file can read.

When a name is written more than once, something has to decide which write a reader sees. The adapter collects the writes in source order and passes them to `@suss/resolution`, which makes that decision the same way for every language. `writesRunInOrder` works out whether the scope's own statements put the writes in order, using a description of Ruby's grammar that this adapter passes in. `valueLeftByWrites` then picks the value the name ends up with. A name written once gets `binds`. A reassigned name that the helper settles gets `endsHolding`, and one it cannot settle does not get either fact. These count as writes: plain assignment, `||=` and `&&=` (which write their whole right side), `+=` and the other compound operators (which write a value the source never states), a multiple assignment, a `for` variable, and a block parameter. A parameter counts as the first write of its name, which is why a parameter that the body assigns again settles on nothing. That answer covers the whole name. What one read of a local has is a separate question, and the next section describes it.

## The body of a method

`src/body/` turns a file into bodies: one for the file, and one for each method, block, lambda and class in it. The README in `packages/resolution/src/body` says what a body is, and these are the parts that are special to Ruby.

```ruby
found = rows.each do |row|
  next if row.ok?
  break row.id if row.known?
end
```

```
~ block A
  ~ write t2 = self.rows().each(&function)
      function (row by position 0)
          if row.ok?() is true
            return nil
          if row.known?() is true
          ~ write t2 = row.id()
            leave A
          otherwise
          ~ return nil
~ write t1 = t2
  write found = t1
```

- `next` in a block is a `return` of the block. `break` writes the call's result and leaves a block of steps around the call. A `return` ends the method, so it says which body it returns from.
- Everything has a value in Ruby. An `if` or a `case` that somebody uses writes its value to a variable at the end of each arm, and the last statement of a method is a `return` nobody wrote.
- `retry` starts the statements before the `rescue` again, so those are in a loop that they leave at the end. An `ensure` is outside of it, because it runs once.
- A bare word is a local when something above it in the same scope gives it a value, and a call of `self` otherwise. A block has the locals around it and those of its own.
- `super` without arguments passes what the parameters have at that line.
- `in [first, second]` has a test that suss doesn't know the result of, since a body can't ask how long a list is. A pattern can give one of its names a value and then not fit.
- `END { }` is `unknown`, because it runs when the program ends.

`kinds.ts` lists every kind of node in the grammar, and a test fails when a new version of the grammar has one that isn't there. Another test compares which arms end with the lowering of a body to its paths.

## What a rewritten name has at each read

```ruby
orders = Order.where(open: true)
orders.count                       # the open orders
orders = orders.where(paid: false) # its receiver has the open orders
orders.each { |order| remind(order) } # the unpaid ones
```

When a local is written more than once, the reads after the same write share a key, which binds to what the local has there. A session of `suss ask why` keeps a key for each read, to show the step through it. The answer comes from the body of the method, or of the file. The resolution package's DESIGN.md describes the walk that works it out.

- A block given to `each`, `map`, `tap` and the other methods in `RUNS_BLOCK_IN_PLACE` runs where the call is, any number of times. Any other block, and a lambda, can run from there on.
- Two blocks that both write `row` for the first time each have a `row` of their own. The key of the whole name is still one for both.
- A local that starts as a parameter keeps the parameter alone under the name's key. A read that no write comes before leads there, and gets what the callers or the loop pass.
- `x = x.where(...)` gives `x` the call. A rule follows the call's receiver only where a pack or the language says the method gives back the same kind of thing.
- `exit` and `abort` don't end a path, as in the lowering of a body to its paths. A constant that's written twice keeps one key for all its reads.
- A read in code that the parser couldn't place, and one that no path gets to, keep the key of the whole name.

`tools/differential` runs random programs under Ruby and checks that every value a read got is one the walk lists.

## Finding the definition behind a constant

Ruby has no imports. A file calls `require` to load another file, and after that every constant either file defines can be reached by name. So the file a name comes from depends on where the constant is defined, and nothing at the reading site records it. The Python and TypeScript adapters emit `imports`; this one binds a reference directly to its definition.

The lookup follows Ruby's rule. A name written inside `module Types; class Wrapper` is tried as `Types::Wrapper::Order`, then `Types::Order`, then `Order`, and the first one that settles wins:

```ruby
module Types
  class Order; end
  class Wrapper
    def build
      Order      # Types::Order, not the top-level one
    end
  end
end
```

When two files define a name under the same nesting, the reference is not bound, because choosing between them would be a guess. A constant built at run time through `const_set` or `Object.const_get` is not bound either, since the adapter does not read those calls.

The adapter collects definitions per file and matches references afterwards, because it can only tell which file defines a constant once it has read every file.

A class that the ancestry walk reaches by name, with no reading site, is found through the naming convention instead. The constant is underscored into a path. The adapter looks for that path under the configured root, then under each directory directly beneath the root, and last under each `concerns` directory inside those. Rails autoloads from every directory under `app`, so `ApplicationController` is `app/controllers/application_controller.rb`. Rails also autoloads from `app/controllers/concerns` and `app/models/concerns`, so a concern written there as `module Auditable` is found by that bare name. When the root and a directory beneath it both have the file, the root's file wins. No other spelling is tried.

## What a class inherits

The adapter records a class's superclass in two facts. `extends` points at whatever the superclass name binds to, so the shared rules can find a method that a base class declares when it is called on a subclass that never overrode it. `extendsNamed` keeps the name as written, because a base class the project does not declare, like `ActiveRecord::Base`, has no node in the run to point at:

```ruby
class Order < ApplicationRecord
end
```

```
extends       order.rb:0-31  order.rb#ApplicationRecord
extendsNamed  order.rb:0-31  ApplicationRecord
```

A pack that matches a library base class reads `extendsNamed`, and follows `extends` to keep going up the chain.

A module mixed in with `include` or `prepend` appears in Ruby's `ancestors` list, so it goes in `extends` too, and every rule that walks an ancestry reaches what the module declares:

```ruby
# account.rb
class Account < ApplicationRecord
  include Account::Associations
end

# associations.rb
module Account::Associations
end
```

```
extends       account.rb:0-68  associations.rb:0-32
extends       account.rb:0-68  account.rb#ApplicationRecord
extendsNamed  account.rb:0-68  ApplicationRecord
```

The mixin goes only in `extends`. `extendsNamed` records the library base a class ends up at, and a module is never one. Putting a mixin there would give the class a second base for a pack to match. The facts come from the same two calls that the syntactic ancestry walk in `ancestry.ts` reads, so both agree on which constant is mixed in, down to the order of `include A, B`.

## A block that runs as part of the body

Ruby itself has no call whose block runs as part of the surrounding class or module body. Libraries define such calls, so a pack lists its library's calls in `bodyBlocks`:

```ts
bodyBlocks: [
  { name: "included", moduleOnly: true },
  { name: "class_methods", moduleOnly: true, definesClassMethods: true },
  { name: "with_options" },
]
```

The adapter reads a declared block's statements as if they were written in the body around it, so a method or a value inside the block belongs to the class or module and is not lost with the block. `moduleOnly` stops a call that the library only offers to modules from matching the same name in a class body. `definesClassMethods` marks that a `def` in the block defines a method on the class itself. The lookup then finds it where it looks for `def self.name`, and never as an instance method.

When no pack in the run declares any of these, every block is read as an ordinary block. The keywords such a call passes down to the calls inside its block are not read.

A `def` inside a block no pack declares, such as a concern's `included do` in a run without the rails pack, still gets the facts of its body, the way a `def` at the top of a file does. The reach walk finds that method by syntax and can make a unit of it, and the reads and calls in the unit's body come from those facts. The method is not put on the class, because the call the block is written with decides which object it lands on. `methodsDefinedUnder` is the one list of the methods a class body statement defines, through its branches and its blocks, and both the reach walk and the value facts read it.

## What a body calls out to

A pack declares the requests its library sends with `@suss/recognize`'s `httpRequests`, which compiles to the pack's `requestRecognizers`. The recognize package's DESIGN.md, under "A request a library sends", says how a chain reads one call.

The adapter hands every call in every method in a file to each pack's hooks, with the ops over the run's facts. A call on the constant is the library's when the facts state the constant as imported from a library, which they do for a constant no file in the run defines, or when the project defines a class or module at that path itself, since Ruby reopens a class written again and a project that adds a method to `Net::HTTP` still sends its requests through the library's class. A call on a local, an instance variable or a method of the class is read when the facts say it was written as one of the library's builder calls. Before discovery reads a file, it settles what every receiver in it was written as in one round, which the hooks then read without asking the rules again. The URL goes through the value evaluator and `pathOf` from `@suss/values`, as a Rails route path does, so an interpolated string gives the path it spells out. A local is keyed by its scope and has no node, so the fact source reads the URL at the argument the call writes.

A call's own path is resolved against the builder's base URL the way Faraday resolves it, which follows RFC 3986. A path that starts with `/` replaces the base's path, and any other path goes after the base's path with one slash between, so under `https://api.example.com/v1`, `get("orders")` goes to `/v1/orders` and `get("/orders")` goes to `/orders`. A `.` segment is dropped and a `..` segment takes the path back one segment. A base that starts with a hole has a base URL in it that suss could not read, so the hole stays in front of the resolved path. The TypeScript reader appends a path to an axios base instead, since axios appends.

Net::HTTP also takes a host on its own. `Net::HTTP.get(host, path, port)` passes the host and the path as two arguments, and `Net::HTTP.new(host, port)` builds a connection with a host and no path, so a call on it goes to its own path at that host. The net-http pack writes the get methods' URL with `hostFirst`, on its chain for the constant only, and its chain for a connection reads `Net::HTTP.new`'s host and port with `reads: "host"`. A host-first method takes that form only when the argument where the path goes reads as a string, the same test Ruby makes. Ruby reads a hash there as headers, and suss also leaves a value it cannot read to the URL form. The fact source reads the host as `http://host:port` through `hostOf`, so the host comes out the same as the host of the URL Net::HTTP sends to.

For a library that sends a request object built separately, the methods table lists the method that sends the request, each request class with the request method it sends, and where the class takes its URL. The hook reads a request built inside the call, one assigned to a name or returned by a method of the class, and one each construction of the class was handed.

A library that takes a URL object in place of a string needs nothing extra from the pack. `URI("...")` and `URI.parse("...")` are part of Ruby, so they have rows in the value tables next to `File.join`, and every reader of a path looks through them.

The enclosing method becomes a `client` unit bound to that request method and path. A method that makes two calls is a client of both. A call written outside any method produces nothing.

A URL that says nothing about where the request goes still makes a request, so its method is a client with no path. That covers a URL passed in whole, a URL suss cannot read at all, and a path made only of holes and slashes, such as `"#{base_url}#{path}"`, unless suss read some of the host, from the call or from the connection's base. `statedRequestPath` in `@suss/values` makes that call for the Python and TypeScript readers too. The base's path does not go in front of a path that says nothing, and a binding with no path pairs with nothing. When the URL comes from `initialize`, each construction is tried first, and the client with no path is what is left when none of them says where the request goes.

The pack also lists which members of the response give the status, the success flag and the body. Those names go on the summary. The method's body is walked the way an action's body is, so a test on one of those members becomes a path whose condition records which member it read. `suss check` then reports a caller that handles a status the other side never sends.

## What a condition tests

The adapter records what a condition tests instead of only its source text. A comparison keeps its two sides and its operator. `nil?` becomes a null check, a member read becomes a truthiness check, `!` becomes a negation, and `&&` and `||` become compound conditions. A member read is recorded as the name it starts from plus the members read off it, so `response.status` is `response` and `["status"]`. A reader can then ask which member a test read. Ruby's own conversions are looked through, so `response.code.to_i` is the same member as `response.code`. Anything not modelled here stays opaque, with its source text.

`paths/predicates.ts` turns these ways of writing a test into the comparisons they mean, so the reader of a status needs one form:

| Written | Read as |
| --- | --- |
| `[404, 410].include?(r.status)`, or a constant for the list | an equality with each value, joined with `or`. A list with a value suss can't tell stays opaque |
| `(200..299).cover?(r.status)`, `r.status.between?(200, 299)`, `when 200...300`, `when 500..` | the bounds the range has, joined with `and` |
| `r.is_a?(Net::HTTPSuccess)`, `Net::HTTPSuccess === r`, `when Net::HTTPSuccess` | a test on the status, between the bounds the pack gives that class under `responseClasses` |
| `status = r.status` and then `status == 404` | in a client, a comparison on `r.status`. A local that more than one statement sets keeps its own name. So does a copy of anything but the response's status, such as `before = task.status`, because the program may have changed `task` by the time it tests `before` |
| `Faraday.get(url).status == 404` | in a client, a comparison on the member of that call, with the call's text, so two calls with different arguments are two tests |
| `r.code == "404"` | in a client, a comparison with the number 404 |

A test inside one statement of a client makes two paths as well when it is on the status: `r.success? ? r.body : nil`, and `r.success?` as what the method gives back.

## What a body does with the database

Ruby code declares no return types, so the adapter cannot do what the Python adapter does and read the return type a method declares. Instead a pack lists the base class the library provides for models:

```ts
storage: [
  {
    baseClasses: ["ActiveRecord::Base"],
    writes: ["update", "destroy", "save", "create", "delete_all"],
    reads: ["find", "find_by", "where", "first", "pluck", "count"],
    givesBack: ["find", "where", "first"],
    byPrimaryKey: { methods: ["find", "update", "destroy"], column: "id" },
    columnArguments: ["select", "pluck", "pick"],
    storageSystem: "postgresql",
  },
]
```

What a model's body declares comes in as a `classBodies` declaration
from `@suss/recognize`. The reader there lists the calls a class body
makes outside every method, through any block written there, and the
adapter states what each declares: an association as a constant
reference read from the class's nesting, a callback as `classCallback`
rows, and a scope's lambda held under the class method's name.

One rule covers every call. A call is database work when `reads` or `writes` lists its method, the class behind its receiver has one of those base classes in its ancestry, and the project does not declare that method itself. Rails puts its own class between the library and every model. Following `extends` through the project and matching `extendsNamed` at the library handles that:

```ruby
class ApplicationRecord < ActiveRecord::Base; end
class Order < ApplicationRecord; end

Order.where(id: 1).first   # one read, against Order, picking rows by id
Order.new(name: name)      # nothing: a constructor asks the database for nothing
Order.transaction { ... }  # nothing: the calls inside it are the database work
Order.recent_for(account)  # nothing: the walk steps into the project's own method
```

A chain is one operation, so the first of those examples counts once, at the outermost call the library defines. That call decides whether the chain is a read or a write. Anything written after it is a method called on the result, and the walk follows it:

```ruby
Order.find(params[:id])&.summary   # one read, against Order, picking by id
Order.where(a: 1).first.name       # one read, against Order, picking by a
```

The constant can be written any way Ruby allows: `Order`, `Shop::Order`, or `::Order` for the top-level class from inside a module that has its own `Order`. The binding facts decide which class each spelling refers to.

When the receiver is something other than a constant, the rules work out its class, and the same rule then applies:

```ruby
def set_order
  @order = Order.find(params[:id])
end

def suspend
  @order.update!(suspended_at: Time.now)   # one write, against Order
  @order.reference                         # nothing: not a method the pack lists
end
```

The receiver is keyed the same way `calleeSpellings` keys it for the walk, and `wantedObjectOf` returns its class. The call counts only when exactly one class comes back, since picking between two would be a guess. `container` is the name the class is declared under, which `rbConstantName` adds to the facts next to the bindings. An association leads to the model it targets, so `@account.statuses.find(params[:id])` is a read against `Status`.

A call to a method the project defines itself is skipped. `wantedDeclaredName` lists the methods the class's ancestry declares, the reach walk steps into that method's body, and the body reports its own database work. A module mixed in with `include` is part of that ancestry, so a `def save` in a concern is stepped into and not recorded here as a write. The facts do not bind a block parameter, so `orders.each { |o| o.save }` records nothing.

## A statement the project wrote itself

A model call shows what it touches in the call. A SQL statement shows it in its text, so the adapter passes the text to `@suss/sql`, and the parse gives the tables, the columns, and what the statement picks rows by.

The pg and BigQuery packs declare the calls that run a statement with `sqlStatements` from `@suss/recognize`, which runs through the ops the section after this one describes. ActiveRecord declares its connection's statements with a `rawSql` pattern, which this adapter reads itself:

```ts
rawSql: [
  {
    constantName: "ActiveRecord::Base",
    baseClasses: ["ActiveRecord::Base"],
    clientBuilders: ["connection", "lease_connection", "retrieve_connection"],
    statements: { execute: { at: 0 }, select_all: { at: 0 } },
    storageSystem: "postgresql",
    dialect: "postgresql",
  },
]
```

Ruby code declares no types, so either reader works out the receiver by following it back to the call that produced it. For a `rawSql` pattern the chain starts at `constantName`, a call in `clientBuilders` returns a client, and `writtenNodeOf` follows each step. A connection stored in a local, in an instance variable or behind a method all give the same result, as the pg pack's `PG.connect` shows:

```ruby
conn = PG.connect(ENV["DATABASE_URL"])
conn.exec("SELECT id, name FROM accounts WHERE tier = $1")  # read, picking by tier
conn.exec("BEGIN")                                          # nothing: no table
other.exec("SELECT id FROM accounts")                       # nothing: PG never gave `other` out
```

The statement goes through the value evaluator first, so a statement built by interpolation, or stored in a constant another file defines, reads the same as one written at the call. Any part the evaluator cannot settle becomes a parameter, standing where the interpolated value would appear in the statement sent to the database:

```ruby
conn.exec("SELECT name FROM accounts WHERE id = #{id}")   # read, picking by id
conn.exec("SELECT id FROM #{params[:table]}")             # nothing: no table settled
```

Some libraries select part of the store before the statement is sent, and some reach rows with no statement at all. The BigQuery pack declares that with `.scope(...)` and `.container(...)` on its `@suss/recognize` chains. A `rawSql` pattern says the same with `addressing` for the calls in the middle of such a chain and `rowCalls` for the calls at the end, though no shipped pack writes either now:

```ts
addressing: { dataset: { says: "scope", at: 0 }, table: { says: "container", at: 0 } },
rowCalls: { insert: { kind: "write" }, data: { kind: "read" } },
```

```ruby
bigquery.dataset("core").query("SELECT id FROM accounts")   # read of accounts in core
bigquery.dataset("core").table("accounts").insert(rows)     # write to accounts in core
bigquery.dataset("core").insert("accounts", rows)           # the same write
```

A row call can take the container as an argument, which is how the last example gives its table. Declare that argument's position in `container`. The container from the chain comes first, and the argument is read only when the chain reached none, so both spellings of `insert` come from one declaration. On a table the same place is passed the rows or a file, and `table.load("gs://bucket/file.json")` writes the table.

`@suss/sql` splits a table written with namespaces in front of it, such as BigQuery's `project.dataset.table`, and the namespace nearest the table becomes the scope. A table name passed to a call goes through `splitQualifiedTable` for the same split, so a call and a statement give the same result. A table written with no namespace belongs to whatever the chain addressed, and to `scope` when the chain addressed nothing.

A table the evaluator can't settle gets a hole, so `"SELECT id FROM archive_#{table}"` is a read of `archive_{table}`. The hole has a label only where the statement interpolates a name, because that's what a caller can be asked about. Without one, `"SELECT id FROM #{pick}"` is a read with no container.

Some libraries, ActiveRecord among them, give out the same client from every subclass of their base class. `baseClasses` declares those bases. The chain can then start at any class whose ancestry includes one of them, or with no receiver at all when the call is written inside such a class:

```ruby
ActiveRecord::Base.connection.execute(sql)   # the constant itself
Account.connection.select_values(sql)        # a model two classes below the base
connection.select_values(sql)                # a bare call inside that model's own class method
```

The ancestry comes from the same rules the model recognizer uses, in `baseClass.ts`, so both readers settle a class the same way.

A model can also take a statement, through `find_by_sql` and `count_by_sql`. `statements` on a storage pattern declares those methods. The tables then come from the statement and not from the model's own container. The first argument can be the statement, or an array whose first element is the statement, because that is how the library takes bind values with it.

A library with its own bind placeholder produces statements no SQL dialect parses. `bindPlaceholder` declares the token, such as ActiveRecord's `?`. The adapter splits the statement at each one, so the parser sees a parameter where the value would go.

## A pack declared with `@suss/recognize`

A pack written with `@suss/recognize`, such as `storageCalls` or `sqlStatements`, compiles to hooks that read only the ops on their context. A `RubyPack` takes those hooks as `invocationRecognizers` and `accessRecognizers`, as a TypeScript pack does, and both lists run over every call in a method, inside `methodStorage` beside the storage patterns. A hook that throws on a call makes nothing of that call, and the failure goes on its pack's tally with the file and line, as a TypeScript recognizer's does. The run goes on.

`rubyFactSource` hands the ops from `@suss/recognize/ops` what only Ruby can read. A call's callee is keyed on the method's name, so its text is the receiver and the name as written, `cache.get`. A class's own method is stated under a spelling of its own, which the ops read back as the plain name. Ruby has no imports, so a value comes from a library when the constant it was made from is the library's constant or one inside it: `Aws::SQS::Client.new` comes from `Aws`. A pack that serves Ruby lists that constant beside the module name the other languages import.

## A block a declared pack claims as a unit of its own

A pack declared with `callbacks(...).unitWhenInPlace(...)` claims the function a call hands over when the source writes it in place, such as the block in `jobs.later { notify }` or the lambda in `jobs.later(-> { notify })`. The block gets a summary of its own, named after the method it is written in, `Store.enqueue.jobs.later#0`. What the block does comes off the method's summary. A name or a symbol, `jobs.later(handler)`, is recorded on the schedule effect and claims nothing.

Ruby reads a method's body during discovery, before anything knows the method has a block a pack claims. So a run whose packs claim sub-units keeps one registry, keyed by the run's facts. The first reader to ask about a method runs every pack's `subUnits` hook over it, with the calls `runsCall` lists for the method on the hook's context. A hook that throws claims nothing in that method, and the failure goes on its pack's tally, as a TypeScript hook's does. After that, every reader of the body leaves the claimed blocks out, through the one check `isClaimed` in `claims.ts`: the calls the summary lists, the calls the storage patterns and the declared hooks read, the environment it reads, the jobs it enqueues, what it prints, the requests that make it a client, the raises that end it, and the lowering, where a call with a claimed block becomes one statement. A block claimed inside another claimed block belongs to the method too, since the method's calls list both.

Any method whose summary is read from its body can claim, whether discovery found it or the walk reached it. The walk starts from each claimed block, as it starts from a discovered unit, and resolves the calls in it the way the method resolved them before the claim. A method only the block calls is still reached. Once every summary is assembled, the hooks run over the method again with each of its summaries' names, and each claim gets a summary. It is reachable internal code, as in TypeScript, so a block in a controller action is not a client of that action's route. It takes the method's binding only when both serve and the binding stays in the process with no key another unit could call it by. It has no inputs. Its body is read the way a method's is, with the method's locals: the calls in the block, and everything `effectsBesidesCalls` reads off a method besides its calls. It has one branch per path through the block, ending where a client caller's paths end: a return, the end of the block, or a throw where it raises. A request the block makes is the block's, so the block is the client of that route, under the claim's name with the method's own name in front.

Only a method claims, so a block in a test example or at the top of a file is never claimed. A method reached on a subclass is summarized again for that class, and only its summary on its own class gets the sub-units.

## What a read picked and what a write set

`selector` lists what the chain picks rows by. It has the keywords of every read along the chain, whether written bare or inside braces, plus the primary key when a method in `byPrimaryKey` gets a positional argument. On a write, `fields` lists what the write was given as data. On a read, it lists only the columns the call asked for by name:

```ruby
Order.find(params[:id])                      # read, selector id
Order.find_by(email: email)                  # read, selector email
Order.where(a: 1).order(:b).first            # read, selector a
Order.pluck(:name, :email)                   # read, fields name and email
Order.create(name: name, email: email)       # write, fields name and email
Order.where(id: id).update_all(state: 1)     # write, selector id, fields state
Order.create(attrs)                          # write, no fields
```

An argument written as a variable or as `params` does not give a column. The last line is the complete result and does not get a gap, since the adapter does not guess at what a variable was set to.

The value each column is given is recorded as well, and the summary says where it came from: `params[:id]` is a read of the request, `params[:id].to_i` the same read converted. The two questions this takes, which input a guard reads and where a column's value came from, are asked for a controller's actions and filters at once, a file at a time, and for the reached methods of a file at once. Asking them for every method in every file instead cost a Rails app 1,600 more evaluations, since most of those methods are never summarized.

Some libraries batch reads for the caller, and the model then appears as an argument instead of on the receiver. graphql-ruby's dataloader is one. A resolver writes `dataloader.with(Sources::Record, ::User).load(id)`, or the shorter `dataload_record(::User, id)`, and the model is `::User`. A pack for such a library declares the calls in `loaders`. Every constant argument of the picking call whose ancestry reaches a storage base counts as a read of that model. The source class passed with it does not reach such a base and drops out, so the pack does not have to say which argument position has the model. This needs a storage pattern in the same run. The graphql-ruby pack records nothing on its own, and one read per model once the activerecord pack is loaded as well. The reach walk cannot follow a call on the loader's result and would report it as an unsettled value. A call the storage recognizer records is not reported as a gap, because the summary already describes what it does. `dataload_association(record, :name)` is left out, because the model behind an association is declared on another class, which nothing here reads yet.

The read itself happens in the source class and not at the call. When a pack declares where `pick` takes the source and which method the library runs on it, the walk steps into that method. `resolveCallee` resolves the call to that method the way it resolves any other callee. The source class gets no unit of its own, and whatever its `fetch` reaches is reported on every field that loads through it.

## The methods a write runs on its own

A model registers methods for the library to run around a write, so a body that writes through the model runs them without calling them by name. `callbacks.eventOf` on a storage pattern declares which events each write method fires. The pack's `classBodies` declaration says which class-body call registers a callback for which events, with `callback(...)` from `@suss/recognize`, and its `narrowedBy` gives the keyword that limits one registration to fewer events.

The adapter reads the registrations once per class body into `classCallback(class, event, method, step, turn)`. `wantedCallbackMethod` in `@suss/resolution` joins that fact to the ancestry and to the `def` behind the name. A callback registered on a base class therefore counts for every class below it. It follows the ancestry chain the base names already come from, with no walk of its own.

A write then reports one invocation for each callback the class registers for that write's event. The reach walk gets the same methods, so each one gets a summary and the write links to it. A read reports no callbacks, and neither does a write method the pack left out of the table.

The invocations are listed in the order the library runs the callbacks, so where each `def` is in the file doesn't matter. The pack gives each registering call a `step`, and every callback of an earlier step runs first. Within a step the order is the one the callbacks are registered in. The superclass registers its callbacks first, then each module the class mixes in, then the class, and `turn` counts the methods inside one body. A callback registered with `prepend: true` has a negative `turn` and goes in front of all the others of its step. An `around_*` callback is listed where it starts. A method registered for two steps is listed once, at the first. `after_commit` callbacks are listed as they're written. Rails before 7.1 runs them last to first, and from 7.1 on a setting decides.

A callback written as a block is not reported. The block has no method name, and the adapter has no way yet to give a block body a summary for the write to link to.

## What a finder gives back

A pack also lists the library methods that return an instance of the model, in `givesBack` on the same storage pattern. For ActiveRecord that is `find`, `first`, `create` and the others that return a record, plus `where`, `order`, `limit` and the others that return a relation. This list differs from `reads`. `new` and `build` return a record without querying the database, and `update_all` runs a query and returns a count. While the run is read, every method in `givesBack` is paired with every base class the pattern lists and added to the facts as `givesBackOne(base, method)`:

```
givesBackOne  ActiveRecord::Base  find
givesBackOne  ActiveRecord::Base  where
```

The shared rules use that fact. `Account.find(params[:id])` resolves to `Account`, so a method called on the result runs the one `Account` declares. A `before_action` that assigns `@account` reaches the action the same way any other instance variable does. A chain is resolved one method at a time, so `Account.where(x).first` resolves to `Account` twice. `Account.first` has no arguments, but the value facts still record it as a call, so the shared rule covers both spellings.

The storage recognizer asks the same rules about a receiver that is not written as a constant. That is how `@account.update(attrs)` after that `before_action` is recorded as a write against `Account`.

## What an association reaches

The pack's `classBodies` declaration lists the class-body calls that declare an association from one model to another, each written with `association(...)` from `@suss/recognize`, which says where the name is, where a `class_name` keyword gives the target, and whether the name is written in the plural. Each such call the adapter reads in a class or module body becomes one fact:

```
declaresAssociation  app/models/account.rb:0-812  statuses  app/models/account.rb:0-812#association:statuses
```

The third column is a constant reference the adapter constructs, because the target class is usually not written anywhere. Rails derives it from the association's name: `has_many :statuses` reaches `Status`, singularised and camelised with the inflections ActiveSupport ships. `class_name: "Status"` on the call gives the name explicitly. When a call has a `class_name` the adapter cannot read as a plain string, the call declares nothing, because a name derived from the association would be wrong.

A project can add words to its inflector. Where and how it does that depends on the library, so the pack reads them and declares the result in `inflections`: acronyms, irregular plurals, uncountable words, and singularisation rules. Each is a plain word or a pattern with nothing library-specific left in it. They are searched before the defaults, the same way ActiveSupport searches its newest rule first. `has_many :kine` reaches `Cow` in a project that declared that inflection, and reaches nothing in a project that did not. An acronym stays whole in the constant name, so `has_many :api_tokens` reaches `APIToken` and not `ApiToken`.

The reference is looked up from the nesting of the declaring class, like every other constant reference, so `has_many :statuses` inside `Admin::Account` tries `Admin::Status` before `Status`. The shared rules handle the rest. A read of `statuses` on an Account resolves to the Status class, and `find` on that result resolves the same way `Account.where(x).first` does.

A concern needs nothing extra. The mixed-in module is in the `extends` ancestry, and statements inside a block a pack declared are read as the module's own. So `has_many :statuses` written in a concern is an association of every class that includes it.

The facts do not record whether an association is a collection. `@account.statuses` and `@account.profile` both resolve to the class, as `Account.where(x)` and `Account.find(x)` already do.

## What a scope defines

A `definesMethod(...)` entry in the pack's `classBodies` declaration says which class-body call defines a class method from a lambda. ActiveRecord's `scope :recent, -> { order(:created_at) }` defines `Account.recent`. The value facts record it the way they record `def self.recent`, as a property of the class holding the lambda:

```
holdsProperty  app/models/account.rb:0-812  self.recent  app/models/account.rb:40-75
```

So the rules settle what `Account.recent` gives back from the lambda's last expression. The reach walk looks a class method up in the class body first, and then asks the facts for a scope on each class and module in the ancestry. A subclass inherits a scope, and a scope in a concern's `included do` block is read as the module's own, so it is found from every class that includes the concern. A scope called on a relation, as in `Account.where(x).recent`, is not followed, because the rules settle the relation on an instance of the model and a scope is a class method.

## What a file reads from the environment

`ENV` is part of the language core, so the adapter recognizes reads of it without a pack. Each read becomes the same `config-read` interaction the TypeScript adapter emits for `process.env.X`, on the `runtime-config` binding. It is written `ENV["X"]` however the source spelled it. The runtime-config checker pairs those reads with what a template declares for the process the file runs in.

The spellings are a read chain declared with `@suss/recognize`, in `stdlib/environment.ts`: `ENV` read only at a key, since it is a hash whose methods are not variables, the getter `fetch`, which raises without a fallback, assignments that change nothing, and reads through a helper. The adapter compiles the chain once and hands it every element reference and call in a body, over the value facts. The rule for whether a read copes with a missing value asks the chain what each test reads, so the rule and the chain agree on what counts as a read, and the value evaluator's row for `ENV.fetch` is made from the chain too.

| Ruby | Recognized as | Defaulted |
| --- | --- | --- |
| `ENV["X"]`, `ENV['X']`, `::ENV["X"]` | a read of `X` | no |
| `ENV.fetch("X")` | a read of `X` | no |
| `ENV.fetch("X", "d")`, `ENV.fetch("X", nil)` | a read of `X` | yes |
| `ENV.fetch("X") { "d" }`, `ENV.fetch("X") do ... end` | a read of `X` | yes |
| any of these followed by `\|\|` (`ENV["X"] \|\| "d"`) | a read of `X` | yes |
| `use(ENV["X"]) if ENV["X"]`, `return fallback unless ENV["X"]` and the reads after it, `ENV.fetch("X") if ENV.key?("X")` | a read of `X` | yes: used only where a test passed |
| `x = ENV["X"]` in a method, then `x` used only inside `if x` or after `return if x.nil?` | a read of `X` | yes |
| `x = ENV["X"]`, then `x` used both inside and outside `if x` | a read of `X` | no |
| `if ENV.fetch("X")`, or `x = ENV.fetch("X")` then `if x` | a read of `X` | no: `fetch` raises before the test runs |
| `raise "..." unless ENV["X"]`, or `return x if x` then `raise "..."` | a read of `X` | no: a missing value ends in a raise |
| `Settings.setting("X")`, where the method reads `ENV[key]` or `ENV.fetch(key)` | a read of `X` at the call | whatever the read inside the method says, or yes when an `\|\|` follows the call |
| `GET.call("X")` or `GET.("X")`, where `GET` is a lambda reading `ENV.fetch(key)` | a read of `X` at the call | whatever the read inside the lambda says, or yes when an `\|\|` follows the call |
| `ENV[name]`, `ENV.fetch("#{prefix}_X")`, `ENV.fetch(:X)` | a read with no name: the name is not a string literal, and no caller supplies one | |
| `ENV[:X]` | a read of `X`, since the facts read a symbol key the way they read a hash's, though `ENV` raises on one | |
| `Client.new`, where `initialize(token: ENV["TOKEN"])` | a read of `TOKEN` at the call, since the default runs there | whatever every default that reads it says |
| `ENV["X"] = "1"`, `ENV.key?("X")`, `Settings::ENV["X"]` | nothing: a write, a membership test, or another constant | |
| `other \|\| ENV["X"]` | `X` not defaulted, since it is the chain's last resort | |

A parameter default runs at the call that leaves its argument out, so the call reports the reads in it and the method's own walk leaves the default out. A `Klass.new` call runs the `initialize` the class writes or inherits. The facts state what each default reads, and once the constants are bound the adapter records, as `rbEnvDefaultRead`, each variable a default reads and whether the read copes. A call reports one read for each variable, defaulted only when every default that reads it copes.

A read inside a method that a pack discovers, such as a resolver method behind a GraphQL field, goes on that unit's summary. A read in the file body, in a class or module body, or in a block at those levels runs when the file loads. It goes on a `module-init` summary named after the file, and each file with such a read gets one. A read inside a method no pack discovers, or inside a lambda, is not reported, because the adapter has no way to know when it runs.

### A configuration file rendered through ERB at boot

Rails renders `config/database.yml` through ERB before it parses the YAML, so this line reads two variables when the app boots:

```yaml
production:
  url: <%= ENV['DATABASE_CONNECTION_POOL_URL'] || ENV['DATABASE_URL'] %>
```

A pack lists the files its library renders this way, in `bootTemplates`. The adapter adds them to the files it walks and reads each one as the Ruby in its tags (`erbTemplate.ts`). Text outside a tag becomes spaces, each tag's code ends in `;`, and the value a `<%= %>` tag prints goes inside `[ ]`, so the parser sees it used as a value instead of thrown away. Every character keeps its offset, so a read is on the line it has in the template. The file then goes through the walk like any other file whose top-level statements run as it loads: its reads go on a `module-init` summary named after the template, such as `database.yml`, with the same defaulted rules as the table above, and a call into project code is followed from there. Above, `DATABASE_CONNECTION_POOL_URL` is defaulted and `DATABASE_URL`, the last resort, is not. ERB evaluates a tag inside a YAML comment too, so such a tag is read. A pack whose `bootTemplates` throws adds no template, and the failure goes on its tally with the run's root as the file, as a throw from a declared discovery pattern, `routesFor` or `routingGaps` goes on its pack's tally with the file it was reading.

Ruby written as a YAML string for a library to evaluate later, such as a Solid Queue recurring task's `command:`, is not in a tag and is not read.

### A name handed to a project helper

When a service reads its environment through a helper method of its own, the variable's name is written at the call to the helper and never next to `ENV`. The value facts record `readsKeyed(site, o, x)` for every read whose key comes from an expression, off any container at all. The adapter records `environmentObject(w)` for every expression that spells `ENV` and passes it somewhere. The rules in `@suss/resolution` join the two and list the reads. When a read's key depends on a parameter, the shared walk in `@suss/recognize` goes from call to call until one of them says the whole name. Its DESIGN.md, under "A value the callers fill in", has the steps.

The adapter asks that question once for the whole run, starting from the environment objects instead of from the read sites or the parameters. A project writes `ENV` in a handful of places and has thousands of callee parameters, so starting from the parameters would take a question per parameter. Starting from the objects returns every such read, in any method, however many helpers deep. It also finds a read written off some other name, since `make_reader(ENV)` returning `->(name) { env.fetch(name) }` never writes `ENV` next to the read.

At each call, the adapter looks up the reads that the call decides, which is one lookup in the result. The name is whatever the evaluator gives for the read's own key with the call's arguments in place, so a constant in the caller's file resolves, and so does a helper that puts `APP_` in front of the name. A name that suss can't work out is a read without one, with the reason in `unread`. The read is reported in the unit where the call is written, so a helper called from two files gives each file its own read. When one call reaches the same name at two sites, that is one read. It counts as defaulted only when every site supplies a fallback, or when an `||` follows the call.

A lambda is read the same way as a method. After `GET = ->(key) { ENV.fetch(key) }`, both `GET.call("X")` and `GET.("X")` read `X`. A lambda gets `func`, `paramOf` and `returnsValue` facts like a method does, and a call written either way runs whatever the receiver evaluates to, instead of a method named `call`. A lambda returned by a method, as in `GET = make_reader`, is read too. The adapter asks what the callee returns as well as what it evaluates to, and one rule states that a call on a name a factory assigned runs the function the factory returned.

A helper passed `ENV` itself is read too. That covers `make_reader(ENV)` returning `->(name) { env.fetch(name) }`, the same object passed through several calls, and a constant assigned `ENV`. The argument has to evaluate to `ENV`; a plain hash reads nothing. A lambda sees the locals of the scope it is written in, which is how it reaches the parameter passed to its factory.

## What a command prints, how it exits, and which flags it takes

These are Ruby's own `Kernel` methods and its standard library, so the adapter reads them the way it reads `ENV`, with no pack.

`puts`, `print` and `warn` with no receiver, and a write to `$stdout`, `STDOUT`, `$stderr` or `STDERR`, become a `stream-write` interaction on an `io` binding, the effect the Node pack records for `console.log`. `JSON.generate(report)` and `report.to_json` record the report's shape with `serialized: json`, and so does a string that puts only whitespace around one of them.

The spellings are two stream-write chains declared with `@suss/recognize`, in `stdlib/streams.ts`, which the same dispatch as the environment chain hands every call in a body. A stream is read the way the facts spell it, so `::STDOUT` writes too, and a stream kept in a local or passed to a helper's parameter writes to that stream wherever the helper writes to it. A call with no receiver is Kernel's only when it runs no method the project wrote: in a class that defines its own `warn`, `warn "x"` calls that method and writes nothing. A write in a method's own parameter default stays on the method, unlike a read of the environment there, which the call that leaves the argument out reports.

`$stdout << line` is a write too. Ruby runs it as the method `<<` called on `$stdout`, so the facts state every `a << b` as that call, keyed on the operator and read off `a`, with `b` its one argument, and the dispatch hands it to the stream chain beside the calls. No body's list of calls includes it, so the walk that follows calls and the packs' hooks see no new call. In `$stdout << a << b` only the first append is a write: the outer one is called on what the inner one returns, and the rules do not take `<<` to return its receiver, since Integer's `<<` is a shift that returns a new number.

`exit`, `exit!` and `abort` end the process. A reached method has one transition, because nothing tells its paths apart. One that ends the process, or raises in a run with a controller pack, has its paths read one at a time instead, so each exit is an `exit` transition and each raise a throw, with the conditions that lead to it. `exit` with no code exits 0, `exit false` and a bare `exit!` exit 1, and `abort` exits 1 after its message, which is recorded as a write to stderr. `exit(main(ARGV))` makes `main`'s return the exit code, through the same `wantedExitSink` question the other adapters ask.

`opts.on("--dir DIR")` in the block of `OptionParser.new`, followed by `parse!(argv)`, records an input read of `--dir` off `argv`. `--[no-]json` declares `--json`.

## Tests a PRD scenario can list

A pack with `tests` turns each example its runner declares into a `test` unit, so a PRD scenario can list it under `coveredBy`. The RSpec pack is the one that does. It declares its groups, examples, shared groups and hooks as a `testCases` match with a `calls` form, and `@suss/recognize` finds the examples through the module ops. An example is a call such as `it` with a block, inside at least one group such as `describe`, in a file the match's `files` collects. The unit is named by each group's title and then its own, joined with ` > `. It has no boundary binding, and its block seeds the walk the way a method does.

An example runs more than its own block. The walk reads every `before` hook and `let!` in the groups around it, and each `let` or `subject` it reads by name, and counts their calls as the example's. It works that list out from the example's block alone, so a replayed scan reads the same blocks. Calls the runner handles itself, such as `expect(x).to eq(y)`, are left out: a read of a `let` or the subject by name, and any call the match's `runner` rule says is the runner's by the name its chain starts from. The mocks are the calls in those blocks that one of the match's `mocks` rules reads, and the adapter finds the file of the class or constant each replaces.

A `let` defines a name for its group and every group inside it, and a sibling group can define its own. Ruby has no scope for that, so in a test file the pack reads, a bare name some group around defines is keyed on that group, `<group call>#<name>`, instead of on the file. The group's `let` or `subject` block is a function bound to that key, so `order.cancel` in an example runs `cancel` on whatever the nearest `let(:order)` gave back. `described_class` reads as the class the nearest group around was given, as though the example had written the constant. Inside a shared group the class depends on who includes it, so the name is keyed on the shared group like any other name its includers supply, and each include site binds it to a function that gives back its own group's class. One includer settles it, and two that describe two classes leave it unsettled. A group given a class with no `subject` of its own has an implicit subject, stated as a function that gives back one of that class. A test file the run does not read as tests keeps the usual keys, so a run without a test pack is unchanged.

A predicate matcher is a call RSpec turns into a method call on the value under test: `expect(order).to be_open` calls `open?` on the order. The pack lists each matcher prefix and the method it becomes, and the reach closure resolves the matcher as that method on the `expect` argument, or on the subject for `is_expected`. A matcher outside an expectation, and one whose prefix the pack does not list, stays a runner call.

A shared group, `shared_examples "x"`, is found by name when a group includes it: in the including file first, then in any file the run reads. The adapter keeps that table across files, from what `@suss/recognize` says each file writes, and hands it to the reader, since the reader reads one file at a time and the title is looked up across all of them. Its examples become test units of each includer, filed and named under the includer, with `it_behaves_like` adding a nested title. They seed the walk once, at their block in the shared group's file, so the walk cannot tell one includer from another. With one includer, the example runs through that includer's groups; with several, it runs through the shared group's own blocks alone. A name the shared group reads but does not define is keyed on the shared group, and once every file is in, the run binds it to what each include site has under that name. Several includers with different values leave it unsettled, which is the answer when which includer ran is not known. A group that includes a shared group in place, with `include_context`, owns every name no nearer group defines, and the run binds the names the shared group defines there. A support file that defines shared groups is read the same way as a test file for this, and doesn't produce units of its own.

A pack with `testClasses` reads tests written as a class, as Minitest and Rails' test cases write them. Each entry is a `testCases` match with a `classes` form, which `@suss/recognize` reads through the module ops. A class whose ancestry reaches one of `classes.inherits`, directly or through a project class, as the shared ancestry rules follow it, is a test class. Each method in it whose name matches `classes.methods.pattern` is a test, and so is each `test "..." do` block, since the Minitest pack's class-body declaration says `test` defines the method `test_` and its description. A method test seeds the walk at the method, with the class as its self, and a block test at its block. Either one runs what `before` lists first, the class's `setup` blocks and `setup` method, the same way an RSpec example runs its hooks.

A pack with `factories` says how a test data library builds a record from a factory it looks up by name, as factory_bot's `create(:order)` and Fabrication's `Fabricate(:order)` do. Once every file is in, the run reads each definition wherever it is written and works out its class: the class keyword it gives, else the class of the factory it builds on or is nested in, else the class its own name camelizes to with the project's acronyms, looked up by qualified name among the classes the run defines. Each build in a file the run reads as tests is then stated as `instanceOf` that class, so a method called on the record resolves the way one called on `Order.new` does. A build anywhere else is left alone.

A no-argument call in an example is kept as a call when it resolves to a method the project defines. Elsewhere such a call is a call only when the rules settle its receiver as an object, and a value a `let` built seldom is, so `order.cancelled?` would otherwise be read as a property.

## What a run after an edit replays

A run with a cache writes a record for every file beside the summaries: the units the file's discovery found, before any file's duplicates were dropped, with each kept unit's summary; the file's load-time unit; and what the walk found for each method written in the file, with each reached method's summary. Every record also says what its work depended on, as the DESIGN.md of `@suss/resolution` describes under "What a piece of work depended on". A run after an edit parses every file and emits every fact again, then replays each record whose dependencies did not change and does the rest again. The output is the same, byte for byte, as a run without the cache.

The record also has the write behind each read of a local that the file writes more than once. A run after an edit takes those from the record of every file that didn't change, and doesn't make its bodies.

Discovery replays a file's units in their order and drops the same duplicates the stored run dropped. A unit the stored run dropped, which no earlier file claims this time, has no stored summary, so that file is discovered again. The walk replays a method's stored scan at the same place in the same round, so the reachable set grows in the same order and the summaries come out in the order a run without the cache writes them.

The indexes the run builds over every file are built again each time, and each lookup a record made in one is repeated and compared: a class's ancestry by name, the methods Ruby makes private methods of every object by name, the blocks that open a class, what a class defines through `define_method`, and which parameters end up naming an environment variable. An ancestry is compared with the methods each of its blocks defines, so a method added to a class invalidates the work that looked on that class.

Ruby binds a constant to its definition in `emitConstantBindings`, by name, once every file is in. A file that starts defining `Api::V1::Status` changes the binding of every `Status` written inside `Api::V1`, without touching the files those references are in. The binding rows are among the rows compared key by key, so the work that asked about one of those references runs again.

The value evaluator remembers what it computed for the rest of the run, and a remembered value asks no questions. A recording run starts each piece of work with nothing remembered, so every question a piece of work depends on is charged to it.

A run where an under-question was given up on its budget writes no records, since such an answer depends on how much the run asked before it.

A run whose packs claim sub-units writes no records either. Which blocks a method claims is decided while its body is read, and the records do not keep it, so such a run is served from the cache only when no file changed, and read again in full after an edit.

A file added or removed since the stored run is handled the way the resolution DESIGN.md describes under "What a piece of work depended on". Two lookups depend on which files exist without going through a fact, so the adapter records them. A constant looked for under the naming convention, such as a controller's base class, is looked for on disk again in a later run, so a base class whose file was added since is found. Which files of the run declare a class by its full name is looked up again the same way.

## A job a body enqueues, and the job itself

A pack lists its job library in `jobs`. There are two kinds. `jobClasses` covers ActiveJob and Sidekiq, where a class's `perform` is what a worker runs and a class method enqueues it. `mailers` covers ActionMailer, where every public instance method is a message and `deliver_later` on a built message enqueues it.

```ts
jobs: [
  {
    type: "jobClasses",
    messageBus: "sidekiq",
    baseClasses: [],
    modules: ["Sidekiq::Job", "Sidekiq::Worker"],
    performMethod: "perform",
    enqueueMethods: { perform_async: 0, perform_in: 1 },
    optionMethods: ["set"],
    queueDeclarations: [{ call: "sidekiq_options", queue: { at: 0, keyword: "queue" } }],
  },
]
```

A class is a job when its ancestry reaches one of `baseClasses`, or when it or a class in its ancestry includes one of `modules`. Both go through the shared ancestry rules: `wantedBaseName` for a base, and `wantedMixinName` for a module, which joins the chain to `mixesInNamed`. The facts record an included module there by the name the project wrote, because a library module such as `Sidekiq::Worker` has no node in the run to point at.

The job's side is a `consumer` unit, bound to a message-bus channel whose subject is the class and whose bus part is the queue its own body declares: `push#PushWorker`. A class that defines no `perform` of its own runs the one its ancestry has, which `wantedMethodBody` finds. When two ancestors define it, the rules do not say which comes first, so the class gets no unit. A mailer's unit is each public method its own body defines, on the channel `UserMailer.welcome`.

The enqueuing side is a `message-send` on the body that makes the call, with the arguments the job is given, starting at the position `enqueueMethods` gives. The receiver is settled the way the storage recognizer settles one: a constant through the bindings, any other value through the rules, and no receiver or `self` as the class the call is written in when it is in one of that class's class methods. Calls in `optionMethods` are looked through, so `Job.set(wait: 1.hour).perform_later(id)` enqueues `Job`. The send says which job only when the job's side has a unit for it, so a send never lacks a consumer because one side settled and the other did not.

| Written as | Recorded as |
| --- | --- |
| `ReportJob.perform_later(id)` | a send to `ReportJob`, with `[id]` |
| `ReportJob.set(wait: 5.minutes).perform_later(id)` | a send to `ReportJob`, with `[id]` |
| `PushWorker.perform_in(30, id)` | a send to `PushWorker`, with `[id]` |
| `UserMailer.with(user: u).welcome(u).deliver_later` | a send to `UserMailer.welcome`, with `[u]` |
| `job_class.perform_later(id)`, where nothing settles `job_class` | a send with no channel, and a gap |
| `Mailer.public_send(name).deliver_later` | a send with no channel, and a gap |
| `Thing.perform_later(id)`, where `Thing` is a class the run reads that is no job | nothing; the walk follows it |

A send with no channel gets its `unfollowedCall` gap from the extractor, with the reason `unsettledJob`, the same way in every language. The walk reports no gap of its own for a call the job recognizer records, nor for the `UserMailer.welcome(u)` that `deliver_later` is called on.

## What a file depends on in the project

Every summary has `metadata.moduleImports`: the project files this file depends on, relative to the workspace root and sorted. Ruby has no import statement, so the list comes from two sources. One is a `require_relative` whose target is a file in the run. The other is a constant the file references that another file in the run defines, so `Settings::REGION` adds the file that defines `Settings`. A plain `require` is not followed, because where it loads from depends on the load path at run time. A file that depends on nothing in the project gets an empty list, and the field is still present. So for a Lambda handler that only requires gems, the checker can still see that its closure is the handler file alone.

## What a field's resolver reaches

A field's resolver method calls project methods, and those call others. Each method the field reaches this way gets its own summary, of kind `library`, bound as `function-call` with `transport: "in-process"` and `recognition: "reachable"`. That summary lists the calls, environment reads and database work in the method's own body. The walk reads a reached body without the run's facts, except for its environment reads and its rescues, which are read over them the way a discovered unit's are. A reached method reports a read through a helper and the reads in the defaults a call runs, and its rescues follow `error ||= e` to a later `raise error` and read the classes `rescue *LIST` spreads. Each invocation effect on a field or a reached method records, in `summary`, which summary the call lands on. A reader answering "what does this field reach" follows `summary` from one unit to the next and never has to match names.

The walk starts at the method behind every unit a pack discovers, and at each file's own load-time statements. For a graphql-ruby field that is the resolver method, found as described under [The method behind a field](#the-method-behind-a-field). For a Rails controller it is the action method. It adds a `calls` fact for each call it can follow in a body, until the set stops growing. A method that two actions both reach gets one summary. A call the walk cannot follow is recorded once per callee, on the summary of the body it is in, as an `unfollowedCall` gap giving the reason. There is no gap when no reader could have done better: a call into a gem, a call through a parameter that some caller passes a method by name into, or a call with no declaration the adapter could find.

A call with a receiver is resolved in two steps. First, the rules in `@suss/resolution` work out what the receiver is, from the value facts that `facts/values.ts` emits. A reassigned local, a name aliased through two more, `Klass.new`, a method that returns `self`, and parentheses are all steps those facts record, and asking `objectOf` about the receiver returns the class the value is an instance of. Second, `ancestry.ts` decides which method of that class runs. That follows Ruby's own lookup: `include` and `prepend` put modules into the lookup order at load time, a subclass overrides what its base declares, and `def self.` methods are looked up in a separate place again. A receiver written as a constant refers to the class object itself, so `Klass.build` looks for `def self.build` and `Klass.new` runs the class's own `initialize`.

Ruby has no separate syntax for a property read. `config.host` and `c.run` parse the same way, so whether an expression is a method call or a property read depends on what its receiver evaluates to. A call with no arguments is a method call when the rules settle its receiver on a function or an object this run defines. A call on `self` with no arguments, such as `self.connection`, is one when the enclosing class's ancestry writes the method. Otherwise it may be a column or an `attr_reader`, and it is a property read. From there a call is resolved like any other call, with the same stops and the same gaps. When the receiver settles on anything else, such as a value a dependency built, a caller's parameter, or a name nothing in the run declares, the call is a property read and produces no invocation and no gap.

A subscript has the same question in it. `config["PORT"]` runs `config`'s `[]` when the project's own class writes one, and takes an entry out of a hash otherwise. It is a call only when the walk finds the method, on the class for `Settings["PORT"]` with `def self.[]` and on the instance for `def []`. The effect's callee is `config.[]`, with the key as its argument. Any other subscript leaves neither an invocation nor a gap. `Hash`, `params` and most models have a `[]` that no file in the run writes, and in an app that doesn't write one either, the rules are never asked about a subscript. A write, `config["PORT"] = 80`, runs `[]=`, which the walk doesn't follow yet.

The effect list records what the walk did. A unit's list is written while its body is read, before anything has decided which kind each expression is. So every call with no arguments goes on the list, every subscript when some class of the run has a `[]`, and every link of a chain (below), and the walk later removes the ones that did not reach a project method. Each one left links to the summary of what it reached, the same way a call with arguments does. A unit whose list ends up empty reports that its body went unread, which is correct for a resolver whose only statement was `object.name`.

A chain is reported once, as its outermost call, whose text already shows every link: `Order.where(id: 1).limit(10).update(name: x)` is one call. A link counts as a call of its own only when the walk follows it into a project method. In `connection.exec_params(sql)`, where `connection` is a private method that reads `ENV.fetch("DATABASE_URL")`, both run, so both are reported and `connection` gets a summary of its own. The same goes for `connection(:primary).exec_params(sql)`, `self.connection.exec_params(sql)`, `Strongbox.connect(:primary).unlock(id)` and `Strongbox.new(:spare).unlock(id)`, which runs the class's `initialize`. A link that `send` or a hash picks is followed into each method it may run. When the walk cannot follow a link, the link comes off the effect list and doesn't get a gap, since the outer call covers it.

The link step matches a call to a summary by its text, and every `send` has the same text. So when a link shares its text with another call in the body and the two run different methods, the walk follows the link, which gives the method its summary, and leaves the link off the list. Otherwise `send(:vault).unlock(id)` would cost a `send(:spare)` beside it the method it runs.

A call comes off the list by its text and its offsets. Two calls with one text can be on one line and only one of them stay, as in `Order.where(id: 1).update(copy: Order.where(id: 2))`.

A call with arguments under a call with no arguments is not a link, because that outer call may be a property read the walk drops. `Filter.new(scope).results` runs the class's `initialize` and then its `results`, so both are reported, each linked to its own summary. `Order.where(id: 1).limit(10).first` is reported as `Order.where(id: 1).limit(10)` when nothing settles what `first` runs on.

An instance variable belongs to the object and not to any one method, so the adapter treats it as a property of the class. An assignment to `@scope` anywhere in the class body records its value on the class under `@scope`, and every read of `@scope` is a property read off that class. A Rails controller sets one in a `before_action` and reads it in the action. Those are two different bodies, so a key local to one method would never join them. `contains` already walks `extends`, so a write in a base controller reaches a read in a subclass with no extra step, and a module the class `include`s is on that path too. Nothing orders two methods against each other, so several writes that disagree leave several values, and a reader that needs one answer sees more than one source. A write that narrows the value, such as `@scope = @scope.where(a: 1)`, is set aside the same way it is for a local.

A call with no receiver, or with `self` as the receiver, does not go to the rules. Ruby looks that name up on whatever `self` is. In an instance method that is an instance, so the lookup goes through the enclosing class's ancestry. In a class method, one written as `def self.x`, inside `class << self`, or inside a block a pack declares as defining class methods, `self` is the class, so the lookup goes through the class methods the class body writes. A module that calls `extend self`, or `module_function`, makes its instance methods class methods too. After the class, Ruby looks among the methods the project defines outside any class, which it mixes into every object as private methods. The adapter follows the same order. A `def` inside a block isn't one of those methods, even at the top of a file. RSpec's `describe` and `Class.new` run their block with another `self`, and the `def` belongs to that object's class. A block that keeps the file's `self`, such as `each`, would make it a method of every object, but the call doesn't say which kind of block it is, and the adapter misses a call rather than link one wrongly. A `def` under a top-level `if` or `begin` still counts.

When none of those declares the name, the call is left for the link step, which matches it by name among the summaries in the caller's file. The one exception is a name the enclosing class declares for the other kind of `self`: a class method, when the call is in an instance method, or an instance method, when the call is in a class method. Ruby never runs that method from there, so the call is placed at itself and the name match does not link it.

In an instance method of a module, `self` is an instance of whichever class includes the module. A name the module and its own ancestors do not define is that class's to supply, so the call also gets an `unfollowedCall` gap that says so. The checker then counts a concern's filter that responds through `render_unauthorized` as partly read. There is no gap when the module includes a module the run did not read, which may define the name, or when every Ruby object has the method, such as `format` or `block_given?`.

The value facts record the same methods on the class. An instance method goes under its name, and a class method under the name spelled as a class member, `.x`, so a class that writes `x` both ways keeps the two apart. A call on a constant, or on `self` in a class method, reads the class member, and a call on anything else reads the instance method, which is how the walk above decides too. A call in the class body outside any method reads both, since a block there often runs on an instance. `new` keeps its plain name. So a why question follows `Klass.x` to a `def` inside `class << self` as it does to `def self.x`, and follows `Klass.new.x` to the instance method. Inside a class method the facts give `self` the class's own key. The walk and the facts read a class body through the same helpers in `ast.ts`, `methodsDefinedAt` and `definesClassMethod`, so they agree on which methods it defines and which of those are class methods. The resolution package's DESIGN.md says how the spelling works for every adapter.

A `def` passed to a call defines its method the same as one written on its own line, because Ruby evaluates the argument before the call runs. `private def x`, `protected def x`, `private memoize def x` and `private_class_method def self.x` all define `x`, and `module_function def x` also makes `x` a class method of the module, as `module_function :x` does. Visibility is read from the same calls, so `private def x` keeps `x` out of a controller's actions.

A bare name with no receiver, no arguments and no parentheses is one of these calls. `visible_items` on its own parses as an identifier, the same node a local variable read produces, so `bareCalls.ts` tells the two apart the way Ruby does. A name the method binds is a local variable, and every other identifier read is a call on self. A parameter, an assignment, a block or lambda parameter, a `for` variable, or a `rescue => err` clause binds a name. Binding is over-approximated on purpose: a name assigned anywhere in the method counts as a local, even when the assignment comes after the read. When the adapter is wrong, it misses a call instead of inventing one. An identifier that spells a name instead of reading a value, like a method's own name or the left side of an assignment, is left alone. An identifier used as another call's receiver reads a value, so `connection` in `connection.exec_params(sql)` is a call when no local binds it. It is a link of the chain, and counts on its own only when it runs a project method.

The value facts read a bare name the same way, using the same table. `handler = build_index` records a `call`, and `handler` evaluates to what `build_index` returns. It never evaluates to the method itself. Every `a.b` records a `call` too, with the method name as the callee and a `readsProperty` on it, whether or not arguments follow, because Ruby cannot refer to a method by name without running it. That lets the shared rules work out what `Faraday.new` and `Account.first` evaluate to, with no step of the adapter's own for each.

A pack can also list the receiverless calls its library defines, in `inheritedMethodNames` on the `controllerActions` pattern. A call to one of those names is left off the effect list and out of the reach walk. The effect list shows what a body reaches in the project, and nothing in the project defines those methods. The list applies to every body the run reads and not only to discovered actions, because the reach walk reaches methods that no pattern discovered. A call with a receiver keeps its effect, so `page.render(json: 1)` is recorded even when a pack declared `render`. This package contains no such names; `@suss/framework-rails` supplies the list for Rails.

| Written as | Followed to |
| --- | --- |
| `helper`, `helper(x)`, `self.helper` or `self.helper(x)`, called in an instance method | that method in the enclosing class's own ancestry |
| `helper.run(x)`, `helper(y).run(x)` or `self.helper.run(x)` | `helper` as above, and `run` the way any call on what a method gave back is |
| `Service.build(y).run(x)` | the class method `build`, and `run` the same way |
| `helper`, `helper(x)` or `self.helper(x)`, called in a class method | the class method of that name written in the enclosing class's own body |
| `helper`, when nothing in the enclosing class defines it | `def helper` written outside any class or block, project-wide |
| `Service.new.method` | `method` in `Service`'s own ancestry |
| `s = Service.new` then `s.method`, however many names apart | `method` in `Service`'s own ancestry |
| `s = Service.new` then `s = s.only(1)`, or `Service.new.only(1).method(x)`, where `only` returns `self` | `only`, then `method` on the next call in the chain |
| `s = Service.new` then `s.method`, written with no arguments at all | `method` in `Service`'s own ancestry |
| `Service.new`, where `Service` declares `initialize` | that `initialize` |
| `@scope = Service.new` in one method, `@scope.method` in another | `method` in `Service`'s own ancestry |
| `@scope = Service.new` in a base class, `@scope.method` in a subclass | `method` in `Service`'s own ancestry |
| `Service.method` | the class method `method` written in `Service`'s own body, as `def self.method` or inside `class << self` |
| `Service.new[x]`, `s[x]` on any of the instances above, or `self[x]` | `[]` in `Service`'s own ancestry |
| `Service[x]` | the class method `[]` written in `Service`'s own body |
| `Service.new(x)`, alone or as `Service.new(x).method(y)` | `initialize` in `Service`'s own ancestry |
| `register(method(:build_index))`, where `register(handler)` calls `handler.call` or `handler.()` | `build_index`, followed from wherever a caller in the run named it, through the parameter `register`'s own body calls |

A method passed by name into a call is followed one hop further than the call itself. `method(:build_index)`, written bare with no receiver, is how Ruby refers to a method without calling it. Only that bare form is followed; `self.method(:build_index)`, with an explicit receiver, is not. The same reference works as an `&`-prefixed block argument, `register(&method(:build_index))`. It is numbered by its position among the call's arguments like any other argument, so `&method(...)` takes whatever slot it is written in. The receiving method's own `&blk` parameter is counted at its declared position among that method's parameters, so the two line up with no separate rule for the block slot.

`handler.call`, with or without parentheses, and the `handler.()` shorthand both invoke the `Proc` or `Method` a parameter is bound to, and both are recognized. A plain block passed with `do...end` or `{ }` is not recognized, and neither is `yield`. A resolver that only ever receives its block that way still gets `unboundParameter` on the call, with no join to fill it.

The walk stops in these cases, with this reason in the gap:

| Written as | Reason |
| --- | --- |
| `obj.send(:method)`, `public_send`, `__send__` | a dynamic send this run does not follow |
| a method the project writes with `define_method`, called on `self` or on a name the rules settled on the class | defined with `define_method`, a body this reader cannot see |
| a name no `define_method` in the class defines, where every `define_method` there was read | looked for further up the ancestry, as if the class wrote none |
| a bare name two files each define at the top level | more than one possible source |
| a local two branches write differently | more than one possible source |
| an instance variable two methods build from different classes | more than one possible source |
| `Rails.cache.delete`, a call into a class this run does not define | outside the run (no gap) |
| `user.orders`, where nothing in the run says what `user` is | no declaration this run could find (no gap) |
| `config.host`, written with no arguments, where the rules settle nothing about `config` | a property read (nothing at all) |
| `entity.name`, where `Entity` gets `name` from `attr_reader` | no declaration this run could find (no gap) |
| a call on what another call gave back, where no fact says what that was | the value could not be settled |
| `handler.call` or `handler.()`, where `handler` is a parameter that some caller in the run passes a method by name into | followed through the join above (no gap) |
| `handler.call` or `handler.()`, where `handler` is a parameter that no caller in the run passes a method by name into | the caller supplies it, and nothing named what it passed |
| `service_class.new.method` where `service_class` is not a constant | the value could not be settled |

The walk does not yet follow a method found only on a superclass past an unread ancestor, a callable read out of a variable, the body of a block passed to `define_method`, or `yield`. A lambda assigned to a name is one of those callables: `handler.call` and `LOADER.call` get an invocation effect with no summary behind it, and no gap. The environment reads described earlier do follow a lambda, because they go through the shared rules and not through this walk.
