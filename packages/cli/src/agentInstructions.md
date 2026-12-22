## suss

suss checks both sides of each boundary in this repository, such as a route and the code that calls it, or a table and the code that reads and writes it.

- Before changing a route, a table, a queue or a function signature, ask the suss MCP server what reads, writes or calls it with `suss_ask`.
- After an edit that crosses a boundary, run `suss_check`. Fix what it reports, or tell the developer why a finding should stay.
- A `suss_check` without findings means the two sides agreed only when `suss_boundaries` lists a boundary with both sides present.
- If a finding looks wrong, or suss missed a bug, crashed or took too long, call `suss_feedback` to draft a report and show the link to the developer. Nothing is posted.
