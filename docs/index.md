---
layout: home
title: Your agent changed two lines. suss shows what they broke.
description: See which callers a change breaks before it merges, with the file and line on both sides. suss reads TypeScript, Python, Ruby, Go and Rust without using AI.
---

<div class="sh">
<h1 class="sh-title"><span class="sh-line">Your agent changed two lines.</span> <span class="sh-line"><span class="suss-name">suss</span> shows what they broke.</span></h1>
<p class="sh-sub">See which callers a change breaks before it merges, with the file and line on both sides.</p>
<div class="sh-cta">

```bash
npx @suss/cli check
```

</div>
</div>

<div class="stage">
<div class="sw" role="figure" aria-label="A two-line change to GET /users/{id}, beside what suss reports about it: the outcomes that moved, and the client that still reads the email the route no longer sends and still expects the 410 the route no longer returns.">
  <div class="sw-head">
    <span class="sw-title">Return deleted accounts as a 200</span>
    <span class="sw-path">src/routes/users.ts</span>
    <div class="sw-toggle">
      <label><input type="radio" name="sw-view" value="code">The diff</label>
      <label><input type="radio" name="sw-view" value="suss" checked>What suss sees</label>
    </div>
  </div>
  <div class="sw-body">
    <div class="sw-col sw-code">
      <span class="sw-label">The diff</span>
      <span class="l hunk">@@ -13,8 +13,8 @@</span>
      <span class="l ctx">&nbsp;&nbsp;&nbsp;if (user.deletedAt) {</span>
      <span class="l del" data-pair="a" tabindex="0">-&nbsp;&nbsp;&nbsp;&nbsp;return c.json({ error: "gone" }, 410);</span>
      <span class="l add" data-pair="a">+&nbsp;&nbsp;&nbsp;&nbsp;return c.json({ id: user.id, status: "deleted" });</span>
      <span class="l ctx">&nbsp;&nbsp;&nbsp;}</span>
      <span class="l ctx">&nbsp;</span>
      <span class="l del" data-pair="b" tabindex="0">-&nbsp;&nbsp;return c.json({ id: user.id, name: user.name, email: user.email });</span>
      <span class="l add" data-pair="b">+&nbsp;&nbsp;return c.json({ id: user.id, name: user.name });</span>
    </div>
    <div class="sw-col sw-suss">
      <span class="sw-label">What suss sees</span>
      <span class="l cmd">$ suss inspect --diff</span>
      <span class="l">~ serves GET /users/{id}&nbsp; src/routes/users.ts::get&nbsp; (3 outcomes)</span>
      <span class="l add behave" data-pair="a" tabindex="0">&nbsp;&nbsp;&nbsp;&nbsp;+ responds 200 { id, status }&nbsp; when&nbsp; findUser() &amp;&amp; findUser().deletedAt</span>
      <span class="l del behave" data-pair="a">&nbsp;&nbsp;&nbsp;&nbsp;- responds 410 { error }&nbsp; when&nbsp; findUser() &amp;&amp; findUser().deletedAt</span>
      <span class="l" data-pair="b" tabindex="0">&nbsp;&nbsp;&nbsp;&nbsp;~ responds 200 { id, name, <span class="del">-email</span> }&nbsp; otherwise</span>
      <span class="l cmd gap">$ suss check</span>
      <span class="l warn caller" data-pair="b">[ERROR] misreadProviderResponse</span>
      <span class="l caller wrap" data-pair="b">&nbsp;&nbsp;The consumer's fall-through path reads "email", but the 200 body the provider sends does not include it, and neither does any other response.</span>
      <span class="l caller" data-pair="b">&nbsp;&nbsp;consumer: <span class="loc">src/web/profile.ts::loadProfile (src/web/profile.ts:1)</span></span>
      <span class="l warn caller" data-pair="a">[WARNING] deadConsumerBranch</span>
      <span class="l caller wrap" data-pair="a">&nbsp;&nbsp;Consumer expects status 410 but provider never produces it</span>
      <span class="l caller" data-pair="a">&nbsp;&nbsp;consumer: <span class="loc">src/web/profile.ts::loadProfile (src/web/profile.ts:1)</span></span>
    </div>
  </div>
</div>
</div>

## Use cases

<div class="bn">
  <div class="bn-item">
    <h3>Catch client and server bugs before they merge</h3>
    <p>A frontend still reads <code>customerName</code> after the route stopped sending it, and <code>suss check</code> points at both sides.</p>
    <div class="bn-out">
      <span class="l">[ERROR] misreadProviderResponse</span>
      <span class="l">&nbsp;&nbsp;provider: src/api.ts::get (src/api.ts:7)</span>
      <span class="l">&nbsp;&nbsp;consumer: src/orderPanel.ts::customerOf (src/orderPanel.ts:1)</span>
    </div>
  </div>
  <div class="bn-item">
    <h3>Answer “what calls this” in one call</h3>
    <p>Your agent runs <code>suss ask</code> before it edits and gets each caller with its file and line, including a client that reaches the route over HTTP.</p>
    <div class="bn-out">
      <span class="l cmd">$ suss ask "what calls GET /orders/{id}"</span>
      <span class="l">1 unit calls GET /orders/{id}:</span>
      <span class="l">&nbsp;&nbsp;customerOf (src/orderPanel.ts:1) through fetch, reads and writes</span>
    </div>
  </div>
  <div class="bn-item">
    <h3>Finish a refactor</h3>
    <p>Before you rename a column or a route, list the code that still reads it on the client and the server.</p>
    <div class="bn-out">
      <span class="l cmd">$ suss ask "what reads mysql:Hat"</span>
      <span class="l">9 units read mysql:Hat:</span>
      <span class="l">&nbsp;&nbsp;HatsController.find_hat! (app/controllers/hats_controller.rb:89) through Hat.find_by(short_id: params[:id])</span>
      <span class="l">&nbsp;&nbsp;Hat.active (app/models/hat.rb:17) through joins(:user).where(doffed_at: nil).merge(User.active)</span>
    </div>
  </div>
  <div class="bn-item">
    <h3>Keep the code and its OpenAPI spec in step</h3>
    <p>A handler that returns a status the spec never declared fails the check.</p>
    <div class="bn-out">
      <span class="l">[ERROR] providerContractViolation</span>
      <span class="l">&nbsp;&nbsp;Handler produces status 422 which the openapi document does not declare</span>
      <span class="l">&nbsp;&nbsp;provider: src/api.ts::post (src/api.ts:6)</span>
    </div>
  </div>
</div>

## Workflows

<div class="wr">
  <div class="wr-item">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H10l-6 4z"/><path d="M9 10.5h6"/></svg>
    <h3>In your agent</h3>
    <p>The Claude Code plugin checks each edit, and the MCP server lets Cursor or Codex ask before they edit.</p>
  </div>
  <div class="wr-item">
    <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="12" rx="2"/><path d="M2 20h20"/></svg>
    <h3>On your laptop</h3>
    <p><code>npx @suss/cli check</code> before you push.</p>
  </div>
  <div class="wr-item">
    <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="6" r="2.2"/><circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="18" r="2.2"/><path d="M6 8.2v7.6M18 15.8V10a3 3 0 0 0-3-3h-5"/></svg>
    <h3>In CI</h3>
    <p><code>suss check --base origin/main</code> as a merge gate, with exit codes your pipeline can act on.</p>
  </div>
</div>

<p class="wr-note">suss runs on your machine against the source and reads TypeScript, Python and Ruby, with Go and Rust in <a href="/reference/compatibility#languages">preview</a>. The same code gives the same answer every run.</p>

## FAQ

<dl class="qa">
  <div>
    <dt><a href="/reference/coverage">Does it work with our stack?</a></dt>
    <dd>TypeScript, JavaScript, Python and Ruby, from Express and Next.js to FastAPI and Rails. Go and Rust are in preview. Not yet Django, tRPC, gRPC or Java.</dd>
  </div>
  <div>
    <dt><a href="/reference/faq#does-it-work-with-a-monolith-a-monorepo-microservices-or-multi-repo">Monolith, monorepo, microservices or multi&#8209;repo?</a></dt>
    <dd>All four. One <code>check</code> reads a monolith or every package of a monorepo, and across repos you share summaries or an OpenAPI spec.</dd>
  </div>
  <div>
    <dt><a href="/reference/faq#does-our-code-leave-our-machines-does-it-use-ai">Does our code leave our machines? Does it use AI?</a></dt>
    <dd>No to both. suss runs where you run it, doesn't send telemetry, and gives the same answer for the same code.</dd>
  </div>
  <div>
    <dt><a href="/reference/faq#do-we-have-to-change-our-code">Do we have to change our code?</a></dt>
    <dd>No. There is nothing to annotate, and <code>suss init</code> picks the packs from your dependencies.</dd>
  </div>
  <div>
    <dt><a href="/reference/faq#how-noisy-is-it">How noisy is it?</a></dt>
    <dd>Errors fail the run and warnings only print. A finding needs both sides read, and you accept one once in <code>.sussignore</code>.</dd>
  </div>
  <div>
    <dt><a href="/reference/faq#we-already-have-types-and-tests-what-does-this-add">We already have types and tests. What does this add?</a></dt>
    <dd>Each of them reads one side. suss compares both sides of each route, table and queue it reads, on every path.</dd>
  </div>
</dl>

## Start here

<div class="suss-cards">
  <a class="suss-card" href="/start/quickstart">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7l5 5-5 5M12 17h8"/></svg>
    <strong>Quickstart</strong>
    <span>One command on your project.</span>
  </a>
  <a class="suss-card" href="/start/use-with-your-agent">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H10l-6 4z"/><path d="M9 10.5h6"/></svg>
    <strong>Use it with your agent</strong>
    <span>One prompt for Claude Code, Cursor, Codex or Antigravity.</span>
  </a>
  <a class="suss-card" href="/start/read-a-pull-request">
    <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="6" r="2.2"/><circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="18" r="2.2"/><path d="M6 8.2v7.6M18 15.8V10a3 3 0 0 0-3-3h-5"/></svg>
    <strong>Read a pull request</strong>
    <span>The behavior diff as a comment.</span>
  </a>
  <a class="suss-card" href="/start/map">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6.5l6-2.5 6 2.5 6-2.5v13.5l-6 2.5-6-2.5-6 2.5z"/><path d="M9 4v13.5M15 6.5V20"/></svg>
    <strong>Map a project</strong>
    <span>Every route and table on one page.</span>
  </a>
  <a class="suss-card" href="/why/the-problem#where-suss-stops">
    <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v6M12 16.5v.5"/></svg>
    <strong>Where suss stops</strong>
    <span>What it doesn't read yet.</span>
  </a>
  <a class="suss-card" href="/packs/recognize/">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/></svg>
    <strong>Build a pack</strong>
    <span>Teach suss a library with <code>@suss/recognize</code>.</span>
  </a>
</div>
