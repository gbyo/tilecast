import { useState } from "react";
import { cn } from "cn";
import { useCatalogHost } from "./host";

/**
 * The plugin's mark at hero size. Artwork loads only from the host's own
 * address. On any failure, or without artwork, the host's glyph shows, so a
 * broken image never leaves a hole.
 */
export function PluginArtwork({
  pluginId,
  iconUrl,
  className,
  glyphClassName = "size-8",
}: {
  pluginId?: string;
  iconUrl?: string;
  className?: string;
  glyphClassName?: string;
}) {
  const { PluginGlyph } = useCatalogHost();
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const artwork = iconUrl && iconUrl !== failedUrl ? iconUrl : null;
  return (
    <div
      data-slot="plugin-artwork"
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-muted text-muted-foreground ring-1 ring-foreground/10",
        className,
      )}
    >
      {artwork ? (
        <img
          src={artwork}
          alt=""
          decoding="async"
          draggable={false}
          referrerPolicy="no-referrer"
          className="size-full object-contain"
          onError={() => setFailedUrl(artwork)}
        />
      ) : (
        <PluginGlyph pluginId={pluginId} className={glyphClassName} />
      )}
    </div>
  );
}
