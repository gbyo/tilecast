import { useTranslation } from "react-i18next";
import type { ManagedNetworkCheck } from "../../../api/domains/installation";
import { StatusText, type Tone } from "../shared";
import { KNOWN_CHECK_CODES } from "./model";

const tones: Record<ManagedNetworkCheck["status"], Tone> = {
  pass: "success",
  warn: "warning",
  fail: "danger",
};

function known(code: string) {
  return KNOWN_CHECK_CODES.find((item) => item === code);
}

/** Host and route checks in product language. Each has a text status. */
export function NetworkChecks({ checks }: { checks: ManagedNetworkCheck[] }) {
  const { t } = useTranslation("system");
  // Older transactions may have repeated category IDs. Preserve distinct
  // legacy checks and collapse only rows that have no distinguishing data.
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const check of checks) {
    if (seen.has(check.id)) repeated.add(check.id);
    seen.add(check.id);
  }
  const rows = new Map(
    checks.map(
      (check) =>
        [
          repeated.has(check.id)
            ? JSON.stringify([
                check.id,
                check.code,
                check.value,
                check.detail,
                check.status,
              ])
            : check.id,
          check,
        ] as const,
    ),
  );
  return (
    <ul className="grid gap-2 rounded-xl bg-muted/40 p-4 text-sm">
      {Array.from(rows, ([key, check]) => {
        const code = known(check.code);
        return (
          <li key={key} className="grid gap-0.5">
            <StatusText tone={tones[check.status]}>
              {code
                ? t(`network.checks.${code}`, { value: check.value ?? "" })
                : (check.detail ?? check.code)}
            </StatusText>
          </li>
        );
      })}
    </ul>
  );
}
