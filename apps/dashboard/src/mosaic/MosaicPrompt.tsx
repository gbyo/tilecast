import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/auth/AuthProvider";
import { useCapabilities } from "@/auth/capabilities";
import { claimMosaicPrompt } from "@/api/domains/mosaic";
import { mosaicKeys, mosaicQueries } from "@/data/mosaic";
import { MosaicConsentDialog } from "./MosaicConsentDialog";

/**
 * Shows the one-time Mosaic consent dialog to the first administrator who
 * opens Studio after a fresh install or an upgrade. The Server hands the
 * prompt to one caller only, so concurrent administrators are not all asked.
 * Accounts without system.manage, Demo Mode and editors never see it.
 */
export function MosaicPrompt({ suppressed }: { suppressed: boolean }) {
  const auth = useAuth();
  const client = useQueryClient();
  const allowed =
    useCapabilities().can("system.manage") && !auth.status?.demoMode;
  const status = useQuery({
    ...mosaicQueries.status(),
    enabled: allowed,
    staleTime: 5 * 60_000,
  });
  const [open, setOpen] = useState(false);
  const asked = useRef(false);
  const claim = useMutation({
    mutationFn: () => claimMosaicPrompt(auth.status?.csrfToken ?? ""),
    onSuccess: (result) => {
      setOpen(result.show);
      void client.invalidateQueries({ queryKey: mosaicKeys.status });
    },
  });
  const { mutate } = claim;
  const pending = status.data?.promptPending === true;
  useEffect(() => {
    if (!allowed || suppressed || !pending || asked.current) return;
    asked.current = true;
    mutate();
  }, [allowed, suppressed, pending, mutate]);

  if (!allowed || !status.data) return null;
  return (
    <MosaicConsentDialog
      status={status.data}
      open={open}
      onOpenChange={setOpen}
    />
  );
}
