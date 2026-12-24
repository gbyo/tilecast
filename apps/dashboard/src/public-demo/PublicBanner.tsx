import { screenKeys } from "../data/screens";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FlaskConical } from "lucide-react";
import { Button } from "../components/ui/button";
import { useConfirm } from "../components/ConfirmDialog";
import { resetPreferences } from "./storage";

export function PublicBanner() {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const client = useQueryClient();
  const { confirm, dialog } = useConfirm();
  const change = useMutation({
    mutationFn: async (reset: boolean) => {
      const response = await fetch(
        reset ? "/api/v1/demo/reset" : "/api/v1/screens/simulated",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(reset ? {} : { name: t("demo.simulated") }),
        },
      );
      if (!response.ok) throw Error();
      if (reset) {
        resetPreferences();
        client.clear();
        location.replace("/demo/");
        location.reload();
      } else {
        const { data } = (await response.json()) as { data: { id: string } };
        await client.invalidateQueries({ queryKey: screenKeys.all });
        await navigate("/screens/" + data.id);
      }
    },
  });
  return (
    <aside
      className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b bg-muted px-4 py-2 text-sm"
      data-testid="demo-mode-banner"
    >
      {dialog}
      <FlaskConical className="size-4 max-sm:hidden" aria-hidden />
      <strong>{t("demo.interactive")}</strong>
      <span className="min-w-0 flex-1 basis-64 text-muted-foreground">
        {t(
          document.documentElement.dataset.demoStorage === "memory"
            ? "demo.temporary"
            : "demo.local",
        )}
      </span>
      {pathname === "/screens" && (
        <Button
          size="sm"
          disabled={change.isPending}
          onClick={() => change.mutate(false)}
        >
          {t("demo.add")}
        </Button>
      )}
      <a
        className="underline underline-offset-4"
        href="/setup/installation-methods/"
      >
        {t("demo.install")}
      </a>
      <Button
        variant="outline"
        size="sm"
        disabled={change.isPending}
        onClick={() => {
          void confirm({
            title: t("demo.confirmReset"),
            action: t("demo.reset"),
            destructive: true,
          }).then((ok) => {
            if (ok) change.mutate(true);
          });
        }}
      >
        {t("demo.reset")}
      </Button>
      {change.isError && <span role="alert">{t("demo.retry")}</span>}
      {pathname === "/assets" && (
        <span className="basis-full text-xs">{t("demo.limits")}</span>
      )}
    </aside>
  );
}
