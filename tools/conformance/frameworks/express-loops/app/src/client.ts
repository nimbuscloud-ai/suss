export async function getLoopItems() {
  const response = await fetch("/loop/items");
  if (response.status === 401) {
    return null;
  }
  return response.json();
}

export async function postLoopItem() {
  const response = await fetch("/loop/items", { method: "POST" });
  if (response.status === 401) {
    return null;
  }
  return response.json();
}

export async function getCallbackNotes() {
  const response = await fetch("/cb/notes");
  if (response.status === 401) {
    return null;
  }
  return response.json();
}

export async function postCallbackNote() {
  const response = await fetch("/cb/notes-create", { method: "POST" });
  if (response.status === 401) {
    return null;
  }
  return response.json();
}

export async function getChangedFirst() {
  const response = await fetch("/changed/first");
  return response.json();
}

export async function getChangedExtra() {
  const response = await fetch("/changed/extra");
  return response.json();
}

export async function getWrappedItem(id: string) {
  const response = await fetch(`/wrapped/item?id=${id}`);
  if (response.status === 404) {
    return null;
  }
  if (response.status === 503) {
    return null;
  }
  return response.json();
}

export async function getByNamePing() {
  const response = await fetch("/by-name/ping");
  return response.json();
}

export async function postByNamePing() {
  const response = await fetch("/by-name/ping", { method: "POST" });
  return response.json();
}

export async function getRestInfo() {
  const response = await fetch("/rest/info");
  return response.json();
}
