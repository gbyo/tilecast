import { useEffect } from "react";

const brand = "Tilecast";

export function formatStudioTitle(label?: string): string {
  const name = label?.trim();
  return name && name !== brand ? `${name} – ${brand}` : brand;
}

/** Only the active page owns the browser title; embedded content opts out. */
export function useDocumentTitle(title: string | undefined) {
  useEffect(() => {
    if (!title) return;
    document.title = title;
    return () => {
      if (document.title === title) document.title = brand;
    };
  }, [title]);
}
