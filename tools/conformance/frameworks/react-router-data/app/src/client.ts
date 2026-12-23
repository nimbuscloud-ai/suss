/** The park's sign screens show the site's pages, so they fetch each one. */

export async function showHome() {
  const response = await fetch("/");
  return response.text();
}

export async function showAbout() {
  const response = await fetch("/about");
  return response.text();
}

export async function showMaps() {
  const response = await fetch("/maps");
  return response.text();
}

export async function showSignUp() {
  const response = await fetch("/sign-up");
  return response.text();
}

export async function signUp(form: FormData) {
  const response = await fetch("/sign-up", { method: "POST", body: form });
  if (response.status === 400) {
    throw new Error("Give a name");
  }

  return response.url;
}

export async function showTrails() {
  const response = await fetch("/trails");
  return response.text();
}

export async function showTrail(trail: string) {
  const response = await fetch(`/trails/${trail}`);
  if (response.status === 404) {
    return null;
  }

  return response.text();
}

export async function showPage(page: string) {
  const response = await fetch(`/${page}`);
  return response.text();
}

export async function showRangers() {
  const response = await fetch("/rangers");
  return response.text();
}

export async function showRota() {
  const response = await fetch("/rangers/rota");
  return response.text();
}

export async function showReport(report: string) {
  const response = await fetch(`/rangers/reports/${report}`);
  return response.text();
}
