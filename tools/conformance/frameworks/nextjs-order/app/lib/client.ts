export async function getItem(id: string) {
  const response = await fetch(`/api/items/${id}`);
  return response.json();
}

export async function getLegacyItem(id: string) {
  const response = await fetch(`/api/legacy-items/${id}`);
  return response.json();
}

export async function getOldDocs() {
  const response = await fetch("/api/old-docs");
  return response.url;
}

export async function getMovedDocs() {
  const response = await fetch("/api/moved-docs");
  return response.url;
}

export async function getMwGuarded(token: string) {
  const response = await fetch("/api/mw-guarded/item", {
    headers: { "x-token": token },
  });
  if (response.status === 401) {
    return null;
  }
  return response.json();
}

export async function getMwScopeGuarded(role: string) {
  const response = await fetch("/api/mw-scope/guarded", {
    headers: { "x-role": role },
  });
  if (response.status === 419) {
    return null;
  }
  return response.json();
}

export async function getMwScopeOpen() {
  const response = await fetch("/api/mw-scope/open");
  return response.json();
}

export async function getMwRewriteFrom() {
  const response = await fetch("/api/mw-rewrite/from");
  return response.json();
}

export async function getMwRewriteTo() {
  const response = await fetch("/api/mw-rewrite/to");
  return response.json();
}

export async function getMwRedirect() {
  const response = await fetch("/api/mw-redirect");
  return response.url;
}

export async function getOpenItem() {
  const response = await fetch("/api/open/item");
  return response.json();
}

export async function getGroupedItem() {
  const response = await fetch("/api/grouped/item");
  return response.json();
}

export async function getPromo() {
  const response = await fetch("/api/promo");
  return response.json();
}

export async function getDocsLatest() {
  const response = await fetch("/api/docs/latest");
  return response.json();
}

export async function getDocsPage() {
  const response = await fetch("/api/docs/guide/intro");
  return response.json();
}

export async function getFilesMeta() {
  const response = await fetch("/api/files/meta");
  return response.json();
}

export async function getFilesRoot() {
  const response = await fetch("/api/files");
  return response.json();
}

export async function getFilesNested() {
  const response = await fetch("/api/files/a/b");
  return response.json();
}

export async function getThrowApp(fail: string) {
  const response = await fetch(`/api/throw-app?fail=${fail}`);
  if (response.status === 500) {
    return null;
  }
  return response.json();
}

export async function getNavNotFound(missing: string) {
  const response = await fetch(`/api/nav-not-found?missing=${missing}`);
  if (response.status === 404) {
    return null;
  }
  return response.json();
}

export async function getNavRedirect() {
  const response = await fetch("/api/nav-redirect");
  return response.url;
}

export async function getNavPermanent() {
  const response = await fetch("/api/nav-permanent");
  return response.url;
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

export async function getMwPagesGuarded(token: string) {
  const response = await fetch("/api/mw-pages-guarded", {
    headers: { "x-token": token },
  });
  if (response.status === 401) {
    return null;
  }
  return response.json();
}

export async function getPagesOpen() {
  const response = await fetch("/api/pages-open");
  return response.json();
}

export async function getLegacyLatest() {
  const response = await fetch("/api/legacy/latest");
  return response.json();
}

export async function getLegacyCatchAll() {
  const response = await fetch("/api/legacy/a/b");
  return response.json();
}

export async function getThrowPages(fail: string) {
  const response = await fetch(`/api/throw-pages?fail=${fail}`);
  if (response.status === 500) {
    return null;
  }
  return response.json();
}

export async function getPagesRedirect() {
  const response = await fetch("/api/pages-redirect");
  return response.url;
}

export async function getPagesIfStatus(alt: string) {
  const response = await fetch(`/api/pages-if-status?alt=${alt}`);
  if (response.status === 202) {
    return "accepted";
  }
  return response.json();
}

export async function getPagesOverwriteStatus() {
  const response = await fetch("/api/pages-overwrite-status");
  if (response.status === 201) {
    return response.json();
  }
  return null;
}
