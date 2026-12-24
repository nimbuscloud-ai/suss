export async function loadReports() {
  const res = await fetch("/admin/reports/today");
  return res.json();
}

export async function loadUsers() {
  const res = await fetch("/admin/users/all");
  return res.json();
}

export async function loadOrders() {
  const res = await fetch("/api/orders");
  return res.json();
}

export async function loadInvoices() {
  const res = await fetch("/api/invoices");
  return res.json();
}
