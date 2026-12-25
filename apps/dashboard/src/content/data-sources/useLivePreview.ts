/**
 * Keeps a Data Source's preview in step with its settings. The Server reads
 * the source again after the settings stop changing, and the last result stays
 * on screen while it does, or if it fails.
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useDebouncedValue } from "../../hooks/use-debounced-value";

// Long enough that typing an address or a number is one read, not several.
const PREVIEW_SETTLE_MS = 700;

// A configuration can hold a whole uploaded file, so the query key names the
// object instead of its contents. Every edit makes a new object.
const versions = new WeakMap<object, number>();
let lastVersion = 0;
function versionOf(configuration: object) {
  const known = versions.get(configuration);
  if (known !== undefined) return known;
  lastVersion += 1;
  versions.set(configuration, lastVersion);
  return lastVersion;
}

export type LivePreview<Result> = {
  result: Result | undefined;
  /** Whether the settings are complete enough to read the source. */
  ready: boolean;
  loading: boolean;
  error: Error | null;
  refresh: () => void;
};

export function useLivePreview<Result>({
  configuration,
  previewDate = "",
  ready,
  load,
}: {
  configuration: object;
  previewDate?: string;
  ready: boolean;
  load: () => Promise<Result>;
}): LivePreview<Result> {
  const settled = useDebouncedValue(configuration, PREVIEW_SETTLE_MS);
  const query = useQuery({
    queryKey: [
      "data-source-live-preview",
      versionOf(configuration),
      previewDate,
    ],
    queryFn: load,
    enabled: ready && settled === configuration,
    retry: false,
    staleTime: Infinity,
  });
  const [last, setLast] = useState(query.data);
  if (query.data !== undefined && query.data !== last) setLast(query.data);
  return {
    result: query.data ?? last,
    ready,
    loading: query.isFetching,
    error: query.error,
    refresh: () => void query.refetch(),
  };
}

/**
 * Whether an address is complete enough to be worth reading. The Server decides
 * whether it may be read, so a local `http://` address counts too.
 */
export function isCompleteUrl(value: string | undefined) {
  let url: URL;
  try {
    url = new URL((value ?? "").trim());
  } catch {
    return false;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  return (
    /[^.]\.[^.]/.test(url.hostname) ||
    url.hostname.startsWith("[") ||
    url.hostname === "localhost" ||
    url.port !== "" ||
    url.pathname !== "/"
  );
}
