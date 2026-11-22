---
layout: home
title: suss, see what each change does to your routes, tables and queues
description: suss reads TypeScript, Python and Ruby and writes down what each route, job and query does on every path. Your coding agent asks it what calls a route or writes a table before it edits, and you see what each change did. It runs on your machine and doesn't use AI.

hero:
  text: 'Your agent''s diff shows the lines it changed. <span class="suss-name">suss</span> shows what your code does now.'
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

<div class="suss-compare">
  <div class="suss-compare-side">
    <div class="suss-compare-title">The diff</div>
<pre><span class="ctx">   if (user.deletedAt) {</span>
<span class="del">-    return c.json({ error: "gone" }, 410);</span>
<span class="add">+    return c.json({ id: user.id, status: "deleted" });</span>
<span class="ctx">   }</span>
<span class="ctx"> </span>
<span class="del">-  return c.json({ id: user.id, name: user.name, email: user.email });</span>
<span class="add">+  return c.json({ id: user.id, name: user.name });</span></pre>
  </div>
  <div class="suss-compare-side suss-compare-suss">
    <div class="suss-compare-title"><code>suss inspect --diff</code></div>
<pre>~ serves GET /users/{id}  src/routes/users.ts::get  (3 outcomes)
  outcomes
    <span class="add">+ responds 200 { id, status }  when  findUser() &amp;&amp; findUser().deletedAt</span>
    <span class="del">- responds 410 { error }  when  findUser() &amp;&amp; findUser().deletedAt</span>
    ~ responds 200 { id, name, <span class="del">-email</span> }  otherwise</pre>
  </div>
</div>

<p class="suss-compare-caption">A deleted account now gets a 200, and <code>email</code> left the response. Every caller that reads a 200 as a live account is now wrong.</p>

## Start here

<div class="suss-cards">
  <a class="suss-card" href="/start/read-a-pull-request">
    <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="6" r="2.2"/><circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="18" r="2.2"/><path d="M6 8.2v7.6M18 15.8V10a3 3 0 0 0-3-3h-5"/></svg>
    <strong>Read a pull request</strong>
    <span>This diff as a comment on every pull request.</span>
  </a>
  <a class="suss-card" href="/start/use-with-your-agent">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H10l-6 4z"/><path d="M9 10.5h6"/></svg>
    <strong>Use it with your agent</strong>
    <span>One prompt for Claude Code, Cursor or Codex.</span>
  </a>
  <a class="suss-card" href="/start/quickstart">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7l5 5-5 5M12 17h8"/></svg>
    <strong>Quickstart</strong>
    <span>Three commands on your own project.</span>
  </a>
  <a class="suss-card" href="/why/the-problem#where-suss-stops">
    <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v6M12 16.5v.5"/></svg>
    <strong>Where suss stops</strong>
    <span>What it does not read yet.</span>
  </a>
</div>
