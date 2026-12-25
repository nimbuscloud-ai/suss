export async function getCleanupOverride() {
  const response = await fetch("/cleanup-returns/override");
  if (response.status === 202) {
    return response.json();
  }
  return null;
}

export async function getCleanupLogOnly() {
  const response = await fetch("/cleanup-returns/log-only");
  return response.json();
}

export async function getErrorRethrow() {
  const response = await fetch("/error-becomes-another/rethrow");
  if (response.status === 409) {
    return null;
  }
  return response.json();
}

export async function getErrorCause() {
  const response = await fetch("/error-becomes-another/cause");
  if (response.status === 422) {
    return null;
  }
  return response.json();
}

export async function getLoopRun() {
  const response = await fetch("/loop-without-an-end/run");
  if (response.status === 404) {
    return null;
  }
  if (response.status === 502) {
    return null;
  }
  return response.json();
}

export async function getContinueRetry() {
  const response = await fetch("/continue-in-a-catch/retry");
  if (response.status === 503) {
    return null;
  }
  return response.json();
}
