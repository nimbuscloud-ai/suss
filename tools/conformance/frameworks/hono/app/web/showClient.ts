export async function listShows() {
  const response = await fetch("/shows");
  if (response.status === 403) {
    return [];
  }

  const body = await response.json();
  return body.shows;
}

export async function showTitle(id: string) {
  const response = await fetch(`/shows/${id}`);
  const body = await response.json();
  if (!response.ok) {
    throw new Error(body.error);
  }

  return body.title;
}

export async function addShow(title: string) {
  const response = await fetch("/shows", {
    method: "POST",
    body: JSON.stringify({ title }),
  });
  if (response.status === 403) {
    throw new Error("not in your region");
  }

  return response.status === 201;
}

export async function listHosts() {
  const response = await fetch("/hosts");
  const body = await response.json();
  return body.hosts;
}

export async function addHost() {
  const response = await fetch("/hosts", { method: "POST" });
  return response.status === 201;
}

export async function loadHost(id: string) {
  const response = await fetch(`/hosts/${id}`);
  const host = await response.json();
  return host.id;
}
