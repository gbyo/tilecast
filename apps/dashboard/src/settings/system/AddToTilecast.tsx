import { QrCode } from "lucide-react";
import { useTranslation } from "react-i18next";
import { SecurityQr } from "../../components/SecurityQr";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../../components/ui/dialog";

export function setupOrigin(address?: string) {
  if (!address || address.length > 512 || !URL.canParse(address)) return;
  const url = new URL(address);
  if (
    !/^https?:\/\/[^/?#@\\\s]+\/?$/i.test(address) ||
    url.port === "0" ||
    url.hostname === "localhost" ||
    url.hostname === "[::1]" ||
    url.hostname === "0.0.0.0" ||
    /^127\./.test(url.hostname)
  )
    return;
  if (
    url.protocol === "http:" &&
    !url.hostname.endsWith(".local") &&
    !/^(?:10\.\d+|192\.168|169\.254|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.\d+$/.test(
      url.hostname,
    )
  )
    return;
  return url.origin;
}

export function AddToTilecast({ address }: { address?: string }) {
  const { t } = useTranslation("system");
  const origin = setupOrigin(address);
  if (!origin) return null;
  return (
    <Dialog>
      <DialogTrigger
        render={<Button variant="outline" size="sm" className="w-fit" />}
      >
        <QrCode />
        {t("network.addToTilecast")}
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("network.addToTilecast")}</DialogTitle>
          <DialogDescription>{t("network.scanServer")}</DialogDescription>
        </DialogHeader>
        <div className="grid justify-items-center gap-3">
          <SecurityQr
            key={origin}
            uri={origin}
            alt={origin}
            failure={t("network.codeUnavailable")}
          />
          <span className="break-all text-sm">{origin}</span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
