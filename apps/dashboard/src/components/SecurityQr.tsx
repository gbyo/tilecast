import QRCode from "qrcode";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import "./SecurityQr.css";

/**
 * Render locally so the URI never goes to a QR service.
 */
export function SecurityQr({
  uri,
  alt,
  failure,
}: {
  uri: string;
  alt?: string;
  failure?: string;
}) {
  const { t } = useTranslation("account");
  const [dataUrl, setDataUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    // A different URI must not keep showing the previous code while its own renders.
    setDataUrl(undefined);
    setFailed(false);
    void QRCode.toDataURL(uri, { margin: 1, width: 220 }).then(
      (value) => {
        if (active) setDataUrl(value);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [uri]);
  if (failed)
    return (
      <p className="security-status">{failure ?? t("security.qr.failed")}</p>
    );
  if (!dataUrl) return <div className="security-qr security-qr--pending" />;
  return (
    <img
      className="security-qr"
      src={dataUrl}
      alt={alt ?? t("security.qr.alt")}
      width={220}
      height={220}
    />
  );
}
