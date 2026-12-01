---
title: Map a project
description: Every route, table and env var in a project on one page, with what each route reaches. Two live examples, and the command that maps your own.
aside: false
---

# Map a project

<figure class="suss-shot">
  <a href="/examples/lobsters.html" target="_blank" rel="noopener">
    <img class="suss-light-only" src="/images/map-lobsters-light.png" width="1280" height="580" alt="The suss map of lobsters: 200 routes, 31 tables, 19 env vars, 26 pairs checked with 12 findings, and 176 calls suss couldn't follow. Below the counts, a finding: POST /stories/check_url_dupe returns 400 and its caller never checks for it.">
    <img class="suss-dark-only" src="/images/map-lobsters-dark.png" width="1280" height="580" alt="The suss map of lobsters in dark mode, with the same counts and finding.">
  </a>
</figure>

<div class="suss-cards">
  <a class="suss-card" href="/examples/lobsters.html" target="_blank" rel="noopener">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>
    <strong>lobsters</strong>
    <span>A Rails app, with Ruby and TypeScript.</span>
  </a>
  <a class="suss-card" href="/examples/full-stack-fastapi-template.html" target="_blank" rel="noopener">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>
    <strong>full-stack-fastapi-template</strong>
    <span>A FastAPI app and its TypeScript client.</span>
  </a>
</div>

## Map your own project

```bash
npx @suss/cli map
```

It writes `.suss/map.html`. The page opens from disk and doesn't load anything from the network.

## Map contents

- **Routes:** what each one returns and when, and the tables and env vars it reaches.
- **Tables:** every route that reads or writes each one, with the line that does it.
- **Calls not followed:** the calls suss couldn't read, and the routes they affect.

Every flag is in the [`suss map` reference](/reference/cli/map).
