import { ledger, open } from "@acme/ledger";

export function openLedger(host: string) {
  ledger.set("password", "EXAMPLE_MARKER_LEDGER_SET");
  open("app", "sk_live_EXAMPLE_MARKER_LEDGER_FORM");
  return open(`https://app:EXAMPLE_MARKER_LEDGER_URL@${host}/v1`);
}
