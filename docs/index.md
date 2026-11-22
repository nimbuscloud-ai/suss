---
layout: home
title: suss, see what each change does to your routes, tables and queues
description: suss reads TypeScript, Python and Ruby and writes down what each route, job and query does on every path. Your coding agent asks it what calls a route or writes a table before it edits, and you see what each change did. It runs on your machine and doesn't use AI.

hero:
  text: '<span class="suss-name">suss</span> runs beside your coding agent and tells you what each change does.'
  tagline: It reads TypeScript, Python and Ruby without using AI, and every answer has a file and a line.
  actions:
    - theme: brand
      text: Quickstart
      link: /start/quickstart
    - theme: alt
      text: Use it with your agent
      link: /start/use-with-your-agent
    - theme: alt
      text: GitHub
      link: https://github.com/nimbuscloud-ai/suss
---

<figure class="suss-shot suss-hero-shot">
  <a href="/examples/lobsters.html" target="_blank" rel="noopener">
    <img class="suss-light-only" src="/images/map-lobsters-light.png" width="1280" height="580" alt="The suss map of lobsters: 200 routes, 31 tables, 19 env vars, 26 pairs checked with 12 findings, and 176 calls suss could not follow. Below the counts, a finding: POST /stories/check_url_dupe returns 400 and its caller never checks for it.">
    <img class="suss-dark-only" src="/images/map-lobsters-dark.png" width="1280" height="580" alt="The suss map of lobsters in dark mode, with the same counts and finding.">
  </a>
  <figcaption><code>suss map</code> on lobsters, a public Rails app. <a href="/examples/lobsters.html" target="_blank" rel="noopener">Open the page</a>.</figcaption>
</figure>

## Ask before you edit

Your agent asks what writes a table, and gets each place with a file and line.

```bash
npx @suss/cli ask "what writes mysql:Story" --dir summaries
```

```
11 units write mysql:Story:
  CommentsController.create (app/controllers/comments_controller.rb:20) through @comment.story.touch(:last_comment_at)
  StoriesController.update#PATCH /mod/stories/{id} (app/controllers/mod/stories_controller.rb:19) through @story.save
  StoriesController.create (app/controllers/stories_controller.rb:25) through @story.save
  StoriesController.destroy#DELETE /stories/{id} (app/controllers/stories_controller.rb:59) through @story.save
  StoriesController.update#PATCH /stories/{id} (app/controllers/stories_controller.rb:224) through @story.save
```

## See what a change did

Two edited lines turned a deleted account's 410 into a 200 and dropped `email`.

```bash
npx @suss/cli inspect --diff before.json after.json
```

```
~ serves GET /users/{id}  src/routes/users.ts::get  (3 outcomes)
    + responds 200 { id, status }  when  findUser() && findUser().deletedAt
    - responds 410 { error }  when  findUser() && findUser().deletedAt
    ~ responds 200 { id, name, -email }  otherwise
```

## Start here

<div class="suss-cards">
  <a class="suss-card" href="/start/quickstart">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7l5 5-5 5M12 17h8"/></svg>
    <strong>Quickstart</strong>
    <span>Three commands on your own project.</span>
  </a>
  <a class="suss-card" href="/start/use-with-your-agent">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H10l-6 4z"/><path d="M9 10.5h6"/></svg>
    <strong>Use it with your agent</strong>
    <span>One prompt for Claude Code, Cursor or Codex.</span>
  </a>
  <a class="suss-card" href="/start/read-a-pull-request">
    <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="6" r="2.2"/><circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="18" r="2.2"/><path d="M6 8.2v7.6M18 15.8V10a3 3 0 0 0-3-3h-5"/></svg>
    <strong>Read a pull request</strong>
    <span>The behavior diff as a comment.</span>
  </a>
  <a class="suss-card" href="/why/the-problem#where-suss-stops">
    <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v6M12 16.5v.5"/></svg>
    <strong>Where suss stops</strong>
    <span>What it does not read yet.</span>
  </a>
</div>
