import type { ManagedHostKey } from "../../api/domains/installation";

export function confirmedSftpKey(input: {
  endpoint: string;
  existingEndpoint?: string;
  existingHostKey?: string;
  scannedEndpoint?: string;
  scannedKey?: ManagedHostKey;
  confirmed: boolean;
}): string | undefined {
  if (input.scannedKey) {
    return input.confirmed && input.scannedEndpoint === input.endpoint
      ? input.scannedKey.authorizedKey
      : undefined;
  }
  return input.existingEndpoint === input.endpoint
    ? input.existingHostKey
    : undefined;
}
