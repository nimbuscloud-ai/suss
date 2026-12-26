export async function runExitInTry() {
  try {
    await fetch("/process-ends-in-a-try/before");
    process.exit(0);
  } finally {
    await fetch("/process-ends-in-a-try/after");
  }
}

export async function runOnlyExitInTry() {
  try {
    process.exit(0);
  } finally {
    await fetch("/process-ends-in-a-try/after");
  }
}
