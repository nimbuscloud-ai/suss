export async function getHeadCheck() {
  const response = await fetch("/head-check");
  return response.ok;
}

export async function headHeadCheck() {
  const response = await fetch("/head-check", { method: "HEAD" });
  return response.ok;
}
