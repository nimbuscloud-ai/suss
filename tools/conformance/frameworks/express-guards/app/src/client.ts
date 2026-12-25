export async function getBoundSecret() {
  const response = await fetch("/bound/secret");
  if (response.status === 403) {
    return null;
  }
  return response.json();
}

export async function getBoundErrorFail() {
  const response = await fetch("/bound-err/fail");
  if (response.status === 503) {
    return null;
  }
  return response.json();
}

export async function getTableGuardData() {
  const response = await fetch("/table-guard/data");
  if (response.status === 401) {
    return null;
  }
  return response.json();
}

export async function getUnreadPathProfile() {
  const response = await fetch("/unread-path/guarded-area/profile");
  if (response.status === 401) {
    return null;
  }
  return response.json();
}

export async function getPkgProtected() {
  const response = await fetch("/pkg-guard/protected");
  if (response.status === 401) {
    return null;
  }
  return response.json();
}
