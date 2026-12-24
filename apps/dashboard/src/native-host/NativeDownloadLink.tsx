import { cn } from "cn";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button, buttonVariants } from "../components/ui/button";
import { Spinner } from "../components/ui/spinner";
import { toast } from "../components/ui/toast";
import { useNativeHost } from "./NativeHostProvider";
import { downloadNativeAttachment } from "./fileExport";

/** Keep normal browser attachment links; native Studio uses the system
 * share sheet (including Save to Files) when its host supports export. */
export function NativeDownloadLink({
  href,
  filename,
  children,
  title,
  variant = "outline",
}: {
  href: string;
  filename: string;
  children: ReactNode;
  title?: string;
  variant?: "default" | "outline" | "ghost";
}) {
  const host = useNativeHost();
  const { t } = useTranslation(["common", "errors"]);
  const controller = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  useEffect(() => () => controller.current?.abort(), []);

  if (host.status !== "ready" || !host.capabilities.systemFileExport) {
    return (
      <a className={cn(buttonVariants({ variant }))} href={href} title={title}>
        {children}
      </a>
    );
  }
  const start = async () => {
    if (controller.current) {
      controller.current.abort();
      return;
    }
    const attempt = new AbortController();
    controller.current = attempt;
    setPending(true);
    try {
      await downloadNativeAttachment(host, href, filename, attempt.signal);
    } catch {
      if (!attempt.signal.aborted) {
        toast.add({ title: t("errors:generic"), type: "error" });
      }
    } finally {
      controller.current = null;
      setPending(false);
    }
  };
  return (
    <Button
      type="button"
      variant={variant}
      title={title}
      aria-busy={pending}
      onClick={() => void start()}
    >
      {pending ? (
        <>
          <Spinner aria-hidden="true" />
          {t("actions.cancel")}
        </>
      ) : (
        children
      )}
    </Button>
  );
}
