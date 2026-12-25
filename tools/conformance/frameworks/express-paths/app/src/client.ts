const { TENANT = "sales" } = process.env;

export async function getHealth() {
  const response = await fetch("/health");
  return response.json();
}

export async function getPageHome() {
  const response = await fetch("/pages/home");
  return response.json();
}

export async function getPageAbout() {
  const response = await fetch("/pages/about");
  return response.json();
}

// Every route addPage registers starts with /pages, so /page is never served.
export async function getBadPage() {
  const response = await fetch("/page");
  return response.json();
}

export async function postPackageReports() {
  const response = await fetch("/pkg/reports", { method: "POST" });
  return response.json();
}

export async function getMountedItems() {
  const response = await fetch("/v2/items");
  return response.json();
}

export async function getAreaOrders() {
  const area = process.env.AREA;
  const response = await fetch(`/api/${area}/orders`);
  return response.json();
}

// No route ends in /lines, whatever AREA is set to.
export async function getAreaLines() {
  const area = process.env.AREA;
  const response = await fetch(`/api/${area}/lines`);
  return response.json();
}

export async function getRegionStock() {
  // biome-ignore lint/complexity/useLiteralKeys: bracket lookup on process.env is what this case tests
  const response = await fetch(`/by-key/${process.env["REGION"]}/stock`);
  return response.json();
}

export async function getTakenApartOrders() {
  const response = await fetch(`/taken-apart/${TENANT}/orders`);
  return response.json();
}
