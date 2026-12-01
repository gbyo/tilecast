import { useTranslation } from "react-i18next";
import type { ManagedNetworkCheck } from "../../../api/domains/installation";
import { StatusText, type Tone } from "../shared";

const tones: Record<ManagedNetworkCheck["status"], Tone> = {
  pass: "success",
  warn: "warning",
  fail: "danger",
};

export const KNOWN_CHECK_CODES = [
  "address_present",
  "address_missing",
  "address_dynamic",
  "interface_down",
  "interface_internal",
  "interfaces_unreadable",
  "discovery_interface",
  "discovery_interface_missing",
  "port_free",
  "port_in_use",
  "ports_unknown",
  "dns_resolved",
  "dns_unresolved",
  "dns_local",
  "route_ok",
  "tls_invalid",
  "timeout",
  "unreachable",
  "unsafe_target",
  "cloudflare_access",
  "cloudflare_challenge",
  "cloudflare_blocked",
  "tunnel_no_route",
  "tunnel_bad_origin",
  "redirected",
  "http_status",
  "not_tilecast",
  "identity_mismatch",
] as const;

function known(code: string) {
  return KNOWN_CHECK_CODES.find((item) => item === code);
}

/** Host and route checks in product language. Each has a text status. */
export function NetworkChecks({ checks }: { checks: ManagedNetworkCheck[] }) {
  const { t } = useTranslation("system");
  return (
    <ul className="grid gap-2 rounded-xl bg-muted/40 p-4 text-sm">
      {checks.map((check, index) => {
        const code = known(check.code);
        return (
          <li key={`${check.id}-${index}`} className="grid gap-0.5">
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
