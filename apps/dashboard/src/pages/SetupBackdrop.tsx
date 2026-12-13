import { useState } from "react";

/**
 * The background of first-run setup and the guided setup that follows it:
 * the organization's sign-in image under a dark overlay. Both pages use it
 * so that setup reads as one sequence. When the image cannot load, the page
 * keeps its plain background and `failed` is true.
 */
export function useSetupBackdrop() {
  const [failed, setFailed] = useState(false);
  const backdrop = failed ? null : (
    <>
      <img
        src="/api/v1/auth/background"
        alt=""
        aria-hidden="true"
        className="fixed inset-0 -z-20 size-full object-cover"
        onError={() => setFailed(true)}
      />
      <div className="fixed inset-0 -z-10 bg-black/40" />
    </>
  );
  return { backdrop, failed };
}

/** The brand chip stays readable on the image. */
export const BACKDROP_BRAND = "rounded-md bg-card/90 px-3 py-1.5";

/**
 * Controls on the image sit on a card-colored chip, like the brand, so they
 * stay readable while the image loads and on any image.
 */
export const BACKDROP_CONTROL = "bg-card/90 hover:bg-card";
