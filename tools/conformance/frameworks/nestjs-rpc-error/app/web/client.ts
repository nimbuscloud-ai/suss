const base = process.env.SHOP_URL ?? "http://localhost:3000";

export async function getPacked(id: string) {
  const response = await fetch(`${base}/packed/${id}`);
  if (response.status === 500) {
    return null;
  }
  return response.json();
}

export async function getChecked(id: string) {
  const response = await fetch(`${base}/checked/${id}`);
  if (response.status === 409) {
    return null;
  }
  return response.json();
}
