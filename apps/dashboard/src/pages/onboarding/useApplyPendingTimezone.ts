import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthProvider";
import { settingsKeys } from "../../data/settings";
import {
  clearPendingOrganizationTimezone,
  pendingOrganizationTimezone,
} from "../onboardingHandoff";

/** Stores the timezone chosen during setup, once, after the Owner exists. */
export function useApplyPendingTimezone(managed: boolean) {
  const auth = useAuth();
  const client = useQueryClient();
  const applied = useRef(false);
  const [error, setError] = useState(false);
  const [pending, setPending] = useState(false);
  const apply = useMutation({
    mutationFn: async () => {
      const timezone = pendingOrganizationTimezone();
      if (!timezone) return;
      const settings = await api.settings();
      await api.updateSettings(
        settings.revision,
        { "organization.timezone": timezone },
        auth.status?.csrfToken ?? "",
      );
      clearPendingOrganizationTimezone(timezone);
      await client.invalidateQueries({ queryKey: settingsKeys.organization });
    },
    onMutate: () => {
      setPending(true);
      setError(false);
    },
    onError: () => setError(true),
    onSettled: () => setPending(false),
  });
  const retry = apply.mutate;
  useEffect(() => {
    if (!managed || applied.current) return;
    applied.current = true;
    if (pendingOrganizationTimezone()) retry();
  }, [retry, managed]);
  return { error, pending, retry: () => retry() };
}
