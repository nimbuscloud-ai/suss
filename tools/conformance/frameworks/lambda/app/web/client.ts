export async function openingTime() {
  const response = await fetch("/hours");
  const hours = await response.json();
  return hours.opens;
}

export async function itemName(id: string) {
  const response = await fetch(`/items/${id}`);
  const body = await response.json();
  if (!response.ok) {
    throw new Error(body.error);
  }

  return body.name;
}

export async function reportItem(name: string) {
  const response = await fetch("/items", {
    method: "POST",
    body: JSON.stringify({ name }),
  });
  if (response.status === 401) {
    throw new Error("Sign in first");
  }

  const report = await response.json();
  return report.ticket;
}
