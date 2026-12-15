import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Lock } from "lucide-react";
import { useAuth } from "../auth/AuthProvider";
import { capabilitySet } from "../auth/capabilities";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../components/ui/empty";

/**
 * Shows a staff page only to an account whose role holds the page's
 * capability: a plugin capability (plugin.<id>.<name>) or a core one. The
 * Server decides every request on its own; this keeps a clerk from landing
 * on a page whose every action would be refused.
 */
export function PluginCapabilityGate({
  capability,
  children,
}: {
  capability: string;
  children: ReactNode;
}) {
  const { t } = useTranslation("plugins");
  const auth = useAuth();
  if (auth.isLoading) return null;
  if (capabilitySet(auth.status).has(capability)) return <>{children}</>;
  return (
    <main className="grid gap-4 p-4">
      <Empty className="border border-dashed">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Lock aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>{t("gate.notAllowedTitle")}</EmptyTitle>
          <EmptyDescription>{t("gate.notAllowedDescription")}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    </main>
  );
}
