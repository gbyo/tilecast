import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { Button } from "@tilecast/ui/button";

/** Copies what to search for in Studio. */
export function CopyPackageId({ packageId }: { packageId: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <>
      <Button
        variant="outline"
        className="w-full"
        onClick={() => {
          void navigator.clipboard.writeText(packageId).then(
            () => setCopied(true),
            () => setCopied(false),
          );
        }}
      >
        {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        {copied ? "Copied" : "Copy package ID"}
      </Button>
      <span role="status" className="sr-only">
        {copied && "Package ID copied"}
      </span>
    </>
  );
}
