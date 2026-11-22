---
layout: home
title: suss, see what each change does to your routes, tables and queues
description: suss reads TypeScript, Python and Ruby and writes down what each route, job and query does on every path. Your coding agent asks it what calls a route or writes a table before it edits, and you see what each change did. It runs on your machine and doesn't use AI.

hero:
  text: '<span class="suss-name">suss</span> runs beside your coding agent and tells you what each change does.'
  tagline: "Before your agent edits a route or a table, it asks suss what calls it and what writes it, and gets every answer with a file and a line. After the edit, you see what changed in behavior. suss reads TypeScript, Python and Ruby on your machine without using AI, so the same code always gets the same answer."
  actions:
    - theme: brand
      text: Quickstart
      link: /start/quickstart
    - theme: alt
      text: Give your agent suss
      link: /start/give-your-agent-suss
    - theme: alt
      text: Open a map
      link: https://suss.sh/examples/lobsters.html
    - theme: alt
      text: GitHub
      link: https://github.com/nimbuscloud-ai/suss
---

## Ask before you edit

An agent about to change how stories are saved asks what else writes the
table. This is lobsters, a public Rails app, read by suss 0.40:

```bash
npx @suss/cli extract --out-dir summaries
npx @suss/cli ask "what writes mysql:Story" --dir summaries
```

```
11 units write mysql:Story:
  CommentsController.create (app/controllers/comments_controller.rb:20) through @comment.story.touch(:last_comment_at)
  StoriesController.update#PATCH /mod/stories/{id} (app/controllers/mod/stories_controller.rb:19) through @story.save
  StoriesController.update#PUT /mod/stories/{id} (app/controllers/mod/stories_controller.rb:19) through @story.save
  StoriesController.undelete (app/controllers/mod/stories_controller.rb:32) through @story.save
  StoriesController.destroy (app/controllers/mod/stories_controller.rb:44) through @story.save
  StoriesController.create (app/controllers/stories_controller.rb:25) through @story.save
  StoriesController.destroy#DELETE /stories/{id} (app/controllers/stories_controller.rb:59) through @story.save
  StoriesController.destroy#PATCH /stories/{story_id}/destroy (app/controllers/stories_controller.rb:59) through @story.save
  StoriesController.undelete (app/controllers/stories_controller.rb:206) through @story.save
  StoriesController.update#PATCH /stories/{id} (app/controllers/stories_controller.rb:224) through @story.save
  ... and 1 more. Run the same command with --all to see them.

warning: app/controllers/comments_controller.rb:20 create: an outcome this run did not read
warning: a writer could be hidden behind one of 134 unfollowed calls elsewhere in this run. Run with --json to see them.
```

Each line gives the unit, the file and line where it writes, and the call
that does the writing. The first one is easy to miss: posting a comment
writes the story too, through `touch`. The warnings say where suss stopped
reading, so you know how much of the code an answer covers.

Your agent asks the same questions over MCP while it works. [Give your
agent suss](/start/give-your-agent-suss) sets that up with one prompt, and
in Claude Code [the suss plugin](/guides/supervise-an-agent) also reports
what each turn changed. [Ask about a codebase](/guides/ask) lists the
questions, such as `what calls`, `what reads` and
`why does <unit> reach <boundary>`.

## See what a change did

Here a pull request edits two lines of one route. `inspect --diff` reads
the summaries from before the change and after it, and prints what moved:

```bash
npx @suss/cli inspect --diff summaries/before.json summaries/after.json
```

```
1 boundary changed: 3 outcomes.

~ serves GET /users/{id}  src/routes/users.ts::get  (3 outcomes)
  outcomes
    + responds 200 { id, status }  when  findUser() && findUser().deletedAt
    - responds 410 { error }  when  findUser() && findUser().deletedAt
    ~ responds 200 { id, name, -email }  otherwise

Changes by file

src/routes/users.ts
  ~ get
```

A deleted account used to get a `410` and now gets a `200`, and `email`
left the success body. Both versions compile, and the response still
matches the `User` type. Every caller that treats a `200` as a live
account is now wrong. [Read a pull request](/start/read-a-pull-request)
puts this diff on every pull request as a comment.

## Find what breaks on the other side

`check` pairs each route with the code that calls it, and each table with
its schema, and reports where the two sides disagree. This finding comes
from the project in the [Quickstart](/start/quickstart):

```bash
npx @suss/cli check --dir summaries/
```

```
[WARNING] unhandledProviderCase
  Provider produces status 404 but no consumer branch handles it
  provider: src/api.ts::get (src/api.ts:7)
  consumer: src/client.ts::loadOrder (src/client.ts:1)
  boundary: hono (http) GET /orders/:reference
  to silence this one, add to the rules in .sussignore.yml:
    - kind: unhandledProviderCase
      boundary: "GET /orders/{reference}"
      provider: { transitionId: "get:response:404:ca40ca7" }
      reason: TODO say why you accept this
```

The client treats every status other than 200 the same way, so a missing
order and a failed request look alike on the screen. Every finding gives
both sides with a file and line, and suss reports a disagreement only
when it read both sides. When you decide a finding is fine, you paste the
rule it prints, and nobody has to make the same call on the next run.
`check --base origin/main` keeps only the findings a branch introduced.

## See the whole project on one page

`suss map` reads a project, checks it, and writes one HTML page with its
routes, tables, env vars and findings. The page loads nothing from the
network, so you open it from disk or send it as a file.

<figure class="suss-shot">
  <a href="/examples/lobsters.html" target="_blank" rel="noopener">
    <img class="suss-light-only" src="/images/map-lobsters-light.png" width="1280" height="580" loading="lazy" alt="The suss map of lobsters: 200 routes, 31 tables, 19 env vars, 26 pairs checked with 12 findings, and 176 calls suss could not follow. Below the counts, a finding: POST /stories/check_url_dupe returns 400 and its caller never checks for it.">
    <img class="suss-dark-only" src="/images/map-lobsters-dark.png" width="1280" height="580" loading="lazy" alt="The suss map of lobsters in dark mode, with the same counts and finding.">
  </a>
  <figcaption>The map of lobsters. <a href="/examples/lobsters.html" target="_blank" rel="noopener">Open the page</a>, or see <a href="/examples/full-stack-fastapi-template.html" target="_blank" rel="noopener">the FastAPI template</a>.</figcaption>
</figure>

## Why you can leave it running

suss reads the code without running it and without using AI. The same
source gives the same answer on every run, and every claim points at a
file you can open. Your code stays on your machine. The one network call
suss makes on its own is a check for a newer release, only in an
interactive terminal, and `SUSS_NO_UPDATE_NOTICE` turns it off.

suss caches what it read for each file, so after the first read it reads
again only what changed. The MCP server does the same whenever a file
changes, so an answer describes the tree as it is now. Reading lobsters
with suss 0.40 on an Apple M2 Max:

<div class="suss-facts">
  <div><b>7.5 s</b><span>First read: 200 routes, Ruby and TypeScript</span></div>
  <div><b>1.9 s</b><span>Read again with nothing changed</span></div>
  <div><b>3.1 s</b><span>Read again after editing one controller</span></div>
</div>

Large TypeScript projects take longer. A first read of a large public
NestJS server takes about three minutes of CPU time and 12 GB of memory,
and the [changelog](/reference/changelog) has the numbers for each
release.

## What it does not do yet

- TypeScript is the furthest along. In Python and Ruby, suss reads
  routes, database calls, outbound HTTP, background jobs and tests, with
  fewer libraries behind each. [Read Python or
  Ruby](/guides/python-and-ruby) says where each language stops.
- One run reads one repository. To check across two, you publish one
  side's summaries and hand them to the other side's run. [Work across
  services](/guides/work-across-services) shows how.
- suss reads code. It cannot see a deploy's runtime configuration, the
  data in your database, or what a library does when no pack describes
  it. When it cannot follow a call, it says so in the answer.
- suss reads a library only through a pack for it, and a library with no
  pack is a gap until someone [writes one](/packs/write-a-pack). The
  [pack catalog](/packs/catalog) lists the packs that ship today.

[Compatibility](/reference/compatibility) has the full list of limits.

## Four ideas

The rest of the documentation is written in four words.

<div class="suss-ideas">
  <div><strong>Boundary</strong><p>Where two pieces of code meet and neither can see the other: a route and its caller, a query and its table, a queue and its consumer.</p></div>
  <div><strong>Summary</strong><p>What suss worked out about one unit: each path it takes, the condition that picks it, what it returns and what it touches.</p></div>
  <div><strong>Check</strong><p>A comparison of the summaries on both sides of one boundary, with a finding wherever the two disagree.</p></div>
  <div><strong>Pack</strong><p>What suss knows about one library, such as which calls register a route or run a query. <code>suss init</code> picks them for you.</p></div>
</div>

[Four ideas](/start/four-ideas) shows each one with the output it
produces.

## Start here

<div class="suss-cards">
  <a class="suss-card" href="/start/quickstart"><strong>Quickstart</strong><span>Read a project and print what each route does on every path, then check it against its schema.</span></a>
  <a class="suss-card" href="/start/give-your-agent-suss"><strong>Give your agent suss</strong><span>One prompt sets suss up in Claude Code, Cursor, Codex or another agent.</span></a>
  <a class="suss-card" href="/start/read-a-pull-request"><strong>Read a pull request</strong><span>Post the behavior diff on every pull request, and keep the findings a branch introduced.</span></a>
  <a class="suss-card" href="/guides/add-to-project"><strong>Add suss to a project</strong><span>A repository with several services, a monorepo, or Python and Ruby beside TypeScript.</span></a>
</div>

- **Comparing the code against a spec you published:** [Check against OpenAPI](/guides/check-against-openapi).
- **Looking something up:** [CLI reference](/reference/cli/) · [Findings catalog](/reference/findings) · [Glossary](/reference/glossary) · [FAQ](/reference/faq).
- **Deciding whether to use it:** [The problem](/why/the-problem) and [Compared to other tools](/why/compared).
- **Your framework is missing:** [Write a pack](/packs/write-a-pack).
- **Consuming the output:** [Summary format](/reference/summary-format), then [IR types](/reference/ir).
