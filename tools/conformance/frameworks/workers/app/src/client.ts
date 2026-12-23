export async function title() {
  const response = await fetch("/");
  return response.text();
}

export async function addLink(target: string) {
  const response = await fetch("/api/links", {
    method: "POST",
    body: JSON.stringify({ target }),
  });
  if (response.status === 401) {
    throw new Error("Sign in first");
  }

  const body = await response.json<{ slug: string; error: string }>();
  if (response.status === 400) {
    throw new Error(body.error);
  }

  return body.slug;
}

export async function followLink(slug: string) {
  const response = await fetch(`/go/${slug}`, { redirect: "manual" });
  if (response.status === 404) {
    return null;
  }

  return response.headers.get("location");
}
