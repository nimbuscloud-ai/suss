const BASE = process.env.PAGES_URL ?? "http://localhost:8080";

// The loop reads `next` after its body, so the path that throws doesn't.
export async function fetchEvents() {
  const items: string[] = [];
  let next: string | undefined;
  do {
    const response = await fetch(`${BASE}/events`, {
      headers: { cursor: next ?? "" },
    });
    const data = await response.json();
    if (response.status === 503) {
      throw new Error(data.error);
    }

    items.push(...data.items);
    next = data.next;
  } while (next);

  return items;
}

// The server sends `page: null` on the last page.
export async function fetchMessages(load: (cursor: string) => void) {
  const response = await fetch(`${BASE}/messages`);
  const data = await response.json();
  if (response.status === 503) {
    throw new Error(data.error);
  }

  const next = data.page?.next;
  if (next) {
    load(next);
  }

  return data.items;
}

// One name has a value from the first response, then one from the second.
export async function fetchArchive() {
  let value = "";
  const report = await fetch(`${BASE}/reports`);
  const first = await report.json();
  if (report.status === 503) {
    throw new Error(first.error);
  }

  value = first.archive;
  const archive = await fetch(`${BASE}/archives`, {
    headers: { cursor: value },
  });
  const second = await archive.json();
  if (archive.status === 503) {
    throw new Error(second.reason);
  }

  value = second.total;
  return value;
}

// Both responses, and both bodies, have the same name.
export async function fetchLimits() {
  let response = await fetch(`${BASE}/accounts`);
  let data = await response.json();
  response = await fetch(`${BASE}/limits`, {
    headers: { region: data.region },
  });
  data = await response.json();
  return data.limit;
}
