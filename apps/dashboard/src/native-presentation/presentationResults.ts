import { z } from "zod";

/**
 * The results a native presentation can return to the main page that
 * opened it, keyed by the result type the bridge carries. A host relays the
 * value unchanged and never interprets it, so Studio validates it on both
 * pages: before presentation/complete and again when presentation/ended
 * delivers it.
 *
 * A result names resources by identifier. The caller loads the resource
 * through its own query owner, which applies the Server's authorization and
 * confirms the resource still exists before the caller changes anything.
 * Never put a credential, a secret, or a whole draft in a result.
 */
const resourceId = z.string().min(1).max(128);

export const presentationResultSchemas = {
  "playlist-selection": z
    .object({
      kind: z.enum(["playlist", "layout"]),
      id: resourceId,
      /** The caller loads the published playlist, as for a managed one. */
      published: z.boolean().optional(),
    })
    .strict(),
} as const;

export type PresentationResultType = keyof typeof presentationResultSchemas;

export type PresentationResultValue<Type extends PresentationResultType> =
  z.infer<(typeof presentationResultSchemas)[Type]>;

export function isPresentationResultType(
  value: unknown,
): value is PresentationResultType {
  return (
    typeof value === "string" && Object.hasOwn(presentationResultSchemas, value)
  );
}

/** The validated value, or null when it does not match its result type. */
export function parsePresentationResult<Type extends PresentationResultType>(
  type: Type,
  value: unknown,
): PresentationResultValue<Type> | null {
  const parsed = presentationResultSchemas[type].safeParse(value);
  return parsed.success ? parsed.data : null;
}
