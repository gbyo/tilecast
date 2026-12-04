import { useState } from "react";
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { MonitorSmartphone, Plus } from "lucide-react";
import { useAuth } from "../auth/AuthProvider";
import { PageHeader } from "../components/PageHeader";
import { useConfirm } from "../components/ConfirmDialog";
import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../components/ui/empty";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "../components/ui/item";
import { Skeleton } from "../components/ui/skeleton";
import { toast } from "../components/ui/toast";
import { apiErrorMessage, useFormatLocale } from "../i18n";
import { CopyValue } from "../plugin-host/hosted/webhooks/CopyValue";
import {
  formatKioskCode,
  kiosksClient,
  kiosksKey,
  type Kiosk,
  type KioskEnrollment,
} from "./api";
import { KioskForm } from "./KioskForm";

/**
 * Kiosks: the shared devices, such as a counter tablet, that show one plugin
 * kiosk page without a signed-in person. Plugin managers create them, hand
 * out their one-time enrollment codes, and revoke them.
 */
export function KiosksPage() {
  const { t } = useTranslation("plugins");
  const overview = useQuery({
    queryKey: kiosksKey,
    queryFn: kiosksClient.list,
  });
  const [adding, setAdding] = useState(false);
  const [enrollment, setEnrollment] = useState<KioskEnrollment | null>(null);
  const pages = overview.data?.pages ?? [];
  const enrollUrl =
    overview.data?.enrollUrl || `${window.location.origin}/kiosk/enroll`;

  return (
    <main className="grid gap-4">
      <PageHeader
        title={t("kiosks.title")}
        description={t("kiosks.description")}
        actions={
          pages.length > 0 && !adding ? (
            <Button
              type="button"
              onClick={() => {
                setEnrollment(null);
                setAdding(true);
              }}
            >
              <Plus data-icon="inline-start" />
              {t("kiosks.add")}
            </Button>
          ) : undefined
        }
      />
      {enrollment && (
        <EnrollmentCode
          enrollment={enrollment}
          enrollUrl={enrollUrl}
          onDone={() => setEnrollment(null)}
        />
      )}
      {adding && (
        <KioskForm
          pages={pages}
          onCancel={() => setAdding(false)}
          onCreated={(created) => {
            setAdding(false);
            setEnrollment(created);
          }}
        />
      )}
      <KioskList overview={overview} onEnrollment={setEnrollment} />
    </main>
  );
}

function KioskList({
  overview,
  onEnrollment,
}: {
  overview: UseQueryResult<Awaited<ReturnType<typeof kiosksClient.list>>>;
  onEnrollment: (enrollment: KioskEnrollment) => void;
}) {
  const { t } = useTranslation("plugins");
  if (overview.isPending) {
    return (
      <div className="grid gap-2" aria-busy="true">
        <Skeleton className="h-16" />
        <Skeleton className="h-16" />
      </div>
    );
  }
  if (overview.isError) {
    return (
      <Alert variant="destructive" role="alert">
        <AlertTitle>{t("kiosks.loadFailed")}</AlertTitle>
        <AlertDescription>{apiErrorMessage(overview.error)}</AlertDescription>
      </Alert>
    );
  }
  const { kiosks, pages } = overview.data;
  if (kiosks.length === 0) {
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <MonitorSmartphone />
          </EmptyMedia>
          <EmptyTitle>{t("kiosks.emptyTitle")}</EmptyTitle>
          <EmptyDescription>
            {pages.length > 0
              ? t("kiosks.emptyDescription")
              : t("kiosks.noPages")}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <ItemGroup className="gap-2">
      {kiosks.map((kiosk) => (
        <KioskRow key={kiosk.id} kiosk={kiosk} onEnrollment={onEnrollment} />
      ))}
    </ItemGroup>
  );
}

const statusVariant: Record<
  Kiosk["status"],
  "default" | "secondary" | "outline" | "destructive"
> = {
  active: "default",
  enrollment_pending: "secondary",
  enrollment_expired: "outline",
  expired: "outline",
  revoked: "outline",
  plugin_unavailable: "destructive",
};

function KioskRow({
  kiosk,
  onEnrollment,
}: {
  kiosk: Kiosk;
  onEnrollment: (enrollment: KioskEnrollment) => void;
}) {
  const { t } = useTranslation("plugins");
  const locale = useFormatLocale();
  const csrfToken = useAuth().status?.csrfToken ?? "";
  const queryClient = useQueryClient();
  const { confirm, dialog } = useConfirm();
  const refresh = () =>
    void queryClient.invalidateQueries({ queryKey: kiosksKey });
  const renew = useMutation({
    mutationFn: () => kiosksClient.renew(kiosk.id, csrfToken),
    onSuccess: (enrollment) => {
      onEnrollment(enrollment);
      refresh();
    },
  });
  const revoke = useMutation({
    mutationFn: () => kiosksClient.revoke(kiosk.id, csrfToken),
    onSuccess: () => {
      toast.add({ title: t("kiosks.revoked"), type: "success" });
      refresh();
    },
  });
  const ended = kiosk.status === "revoked" || kiosk.status === "expired";
  const date = (value: string) =>
    new Date(value).toLocaleString(locale, {
      dateStyle: "medium",
      timeStyle: "short",
    });
  const confirmRenew = async () => {
    const ok = await confirm({
      title: t("kiosks.renewTitle", { name: kiosk.name }),
      body: t("kiosks.renewBody"),
      action: t("kiosks.renew"),
    });
    if (ok) renew.mutate();
  };
  const confirmRevoke = async () => {
    const ok = await confirm({
      title: t("kiosks.revokeTitle", { name: kiosk.name }),
      body: t("kiosks.revokeBody"),
      action: t("kiosks.revoke"),
      destructive: true,
    });
    if (ok) revoke.mutate();
  };
  return (
    <Item variant="outline">
      {dialog}
      <ItemContent className="min-w-0 gap-1">
        <ItemTitle className="flex flex-wrap items-center gap-2">
          {kiosk.name}
          <Badge variant={statusVariant[kiosk.status]}>
            {t(`kiosks.status.${kiosk.status}`)}
          </Badge>
        </ItemTitle>
        <ItemDescription className="line-clamp-none">
          {kiosk.pluginName} · {kiosk.pageTitle}
        </ItemDescription>
        <ItemDescription className="line-clamp-none">
          {kiosk.lastUsedAt
            ? t("kiosks.lastUsed", { when: date(kiosk.lastUsedAt) })
            : t("kiosks.neverUsed")}{" "}
          ·{" "}
          {kiosk.revokedAt
            ? t("kiosks.revokedAt", { when: date(kiosk.revokedAt) })
            : t("kiosks.expires", { when: date(kiosk.expiresAt) })}
        </ItemDescription>
        {(renew.error || revoke.error) && (
          <Alert variant="destructive" role="alert">
            <AlertDescription>
              {apiErrorMessage(renew.error ?? revoke.error)}
            </AlertDescription>
          </Alert>
        )}
      </ItemContent>
      {!ended && (
        <ItemActions className="flex-wrap">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={renew.isPending || kiosk.status === "plugin_unavailable"}
            onClick={() => void confirmRenew()}
          >
            {t("kiosks.renew")}
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={revoke.isPending}
            onClick={() => void confirmRevoke()}
          >
            {t("kiosks.revoke")}
          </Button>
        </ItemActions>
      )}
    </Item>
  );
}

/** The one-time code, shown once, with where to type it. */
function EnrollmentCode({
  enrollment,
  enrollUrl,
  onDone,
}: {
  enrollment: KioskEnrollment;
  enrollUrl: string;
  onDone: () => void;
}) {
  const { t } = useTranslation("plugins");
  const locale = useFormatLocale();
  return (
    <Alert role="status">
      <AlertTitle>
        {t("kiosks.codeTitle", { name: enrollment.kiosk.name })}
      </AlertTitle>
      <AlertDescription className="grid gap-3">
        <p
          className="font-mono text-3xl font-medium tracking-widest text-foreground"
          aria-label={t("kiosks.codeLabel")}
        >
          {formatKioskCode(enrollment.code)}
        </p>
        <p>
          {t("kiosks.codeHint", {
            when: new Date(enrollment.expiresAt).toLocaleTimeString(locale, {
              timeStyle: "short",
            }),
          })}
        </p>
        <CopyValue label={t("kiosks.enrollAddress")} value={enrollUrl} />
        <div>
          <Button type="button" variant="outline" size="sm" onClick={onDone}>
            {t("kiosks.codeDone")}
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}
