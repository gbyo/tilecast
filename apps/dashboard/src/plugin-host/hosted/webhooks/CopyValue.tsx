import { Copy } from "lucide-react";
import { useRef } from "react";
import { useTranslation } from "react-i18next";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { toast } from "@/components/ui/toast";

/** A read-only value with a copy button, for an endpoint or a new token. */
export function CopyValue({ label, value }: { label: string; value: string }) {
  const { t } = useTranslation("plugins");
  const input = useRef<HTMLInputElement>(null);
  // Without the Clipboard API (plain HTTP, some embedded browsers) select the
  // value so the user can copy it by hand, and say so.
  const failed = () => {
    input.current?.select();
    toast.add({ title: t("hosted.webhooks.copyFailed"), type: "error" });
  };
  const copy = () => {
    if (!navigator.clipboard?.writeText) {
      failed();
      return;
    }
    navigator.clipboard
      .writeText(value)
      .then(
        () =>
          toast.add({ title: t("hosted.webhooks.copied"), type: "success" }),
        failed,
      );
  };
  return (
    <InputGroup>
      <InputGroupInput
        ref={input}
        aria-label={label}
        readOnly
        value={value}
        className="font-mono text-xs"
        onFocus={(event) => event.currentTarget.select()}
      />
      <InputGroupAddon align="inline-end">
        <InputGroupButton
          type="button"
          size="icon-xs"
          aria-label={t("hosted.webhooks.copy", { label })}
          onClick={copy}
        >
          <Copy aria-hidden="true" />
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  );
}
