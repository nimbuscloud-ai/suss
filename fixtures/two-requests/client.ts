// Functions that make more than one request. Each request a function
// makes is a client of its own; the last helper sends one request twice,
// so it is one client.

export async function saveSprocket(sprocket: { id: string; name: string }) {
  await fetch("/api/sprockets", {
    method: "POST",
    body: JSON.stringify(sprocket),
  });
  await fetch(`/api/sprockets/${sprocket.id}/notify`, { method: "POST" });
}

export async function swapGizmo(id: string) {
  const current = await fetch(`/api/gizmos/${id}`);
  const gizmo = await current.json();
  const res = await fetch(`/api/gizmos/${id}`, {
    method: "PUT",
    body: JSON.stringify({ ...gizmo, swapped: true }),
  });
  return res.status;
}

export async function pingDoohickey() {
  const first = await fetch("/api/doohickeys/ping", { method: "POST" });
  if (first.ok) {
    return first.status;
  }
  const again = await fetch("/api/doohickeys/ping", { method: "POST" });
  return again.status;
}
