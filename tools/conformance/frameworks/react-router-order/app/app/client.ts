export async function getHome() {
  const response = await fetch("/");
  return response.text();
}

export async function getLogin() {
  const response = await fetch("/login");
  return response.text();
}

export async function postLogin(form: FormData) {
  const response = await fetch("/login", { method: "POST", body: form });
  if (response.status === 400) {
    return null;
  }
  return response.url;
}

export async function getOpenItem() {
  const response = await fetch("/open/item");
  return response.text();
}

export async function getProtectedItem(token: string) {
  const response = await fetch("/protected/item", {
    headers: { "x-token": token },
  });
  return response.redirected ? null : response.text();
}

export async function getAdminItem(token: string, role: string) {
  const response = await fetch("/protected/admin", {
    headers: { "x-token": token, "x-role": role },
  });
  if (response.status === 403) {
    return null;
  }
  return response.redirected ? null : response.text();
}

export async function getNestedSecret(token: string, role: string) {
  const response = await fetch("/nested/secret", {
    headers: { "x-token": token, "x-role": role },
  });
  if (response.status === 401 || response.status === 403) {
    return null;
  }
  return response.text();
}

export async function getItems() {
  const response = await fetch("/api/items");
  return response.json();
}

export async function postItems(title: string) {
  const response = await fetch("/api/items", {
    method: "POST",
    body: JSON.stringify({ title }),
  });
  if (response.status === 422) {
    return null;
  }
  return response.json();
}

export async function getItem(id: string) {
  const response = await fetch(`/api/items/${id}`);
  if (response.status === 404) {
    return null;
  }
  return response.json();
}

export async function getDocsLatest() {
  const response = await fetch("/docs/latest");
  return response.json();
}

export async function getDocsSplat() {
  const response = await fetch("/docs/guide/intro");
  return response.json();
}

export async function getAboutLang(lang: string) {
  const response = await fetch(`/${lang}/about`);
  return response.json();
}

export async function getStrictCase(id: string) {
  const response = await fetch(`/StrictCase/${id}`);
  return response.json();
}

export async function getKept() {
  const response = await fetch("/api/kept");
  return response.json();
}

export async function getCondOn() {
  const response = await fetch("/api/cond-on");
  return response.json();
}

export async function getLoopAlpha() {
  const response = await fetch("/api/loop/alpha");
  return response.json();
}

export async function getLoopBeta() {
  const response = await fetch("/api/loop/beta");
  return response.json();
}

export async function getThrowLoader(fail: string) {
  const response = await fetch(`/api/throw-loader?fail=${fail}`);
  if (response.status === 500) {
    return null;
  }
  return response.json();
}

export async function getThrowResponse(gone: string) {
  const response = await fetch(`/api/throw-response?gone=${gone}`);
  if (response.status === 410) {
    return null;
  }
  return response.json();
}

export async function getThrowData(tea: string) {
  const response = await fetch(`/api/throw-data?tea=${tea}`);
  if (response.status === 418) {
    return null;
  }
  return response.json();
}

export async function getIfStatus(alt: string) {
  const response = await fetch(`/api/if-status?alt=${alt}`);
  if (response.status === 202) {
    return "accepted";
  }
  return response.json();
}

export async function getLoopStatus(items: string) {
  const response = await fetch(`/api/loop-status?items=${items}`);
  if (response.status === 422) {
    return "invalid";
  }
  if (response.status === 202) {
    return "warn";
  }
  return response.json();
}

export async function getDefaultStatus(created: string) {
  const response = await fetch(`/api/default-status?created=${created}`);
  if (response.status === 201) {
    return "created";
  }
  return response.json();
}

export async function getOverwriteStatus() {
  const response = await fetch("/api/overwrite-status");
  if (response.status === 201) {
    return response.json();
  }
  return null;
}

export async function getOverwriteBothArms(mode: string) {
  const response = await fetch(`/api/overwrite-both-arms?mode=${mode}`);
  if (response.status === 201) {
    return "new";
  }
  return response.json();
}

export async function getOverwriteKey() {
  const response = await fetch("/api/overwrite-key");
  return response.json();
}

export async function getArmEnds(allow: string) {
  const response = await fetch("/api/arm-ends", {
    headers: { "x-allow": allow },
  });
  if (response.status === 403) {
    return null;
  }
  return response.json();
}

export async function getTryCatch(id: string) {
  const response = await fetch(`/api/try-catch?id=${id}`);
  if (response.status === 500) {
    return null;
  }
  return response.json();
}

export async function getTryFinally(id: string) {
  const response = await fetch(`/api/try-finally?id=${id}`);
  if (response.status === 202) {
    return response.json();
  }
  return null;
}

export async function getSubclassField() {
  const response = await fetch("/api/subclass-field");
  if (response.status === 201) {
    return response.json();
  }
  return null;
}
