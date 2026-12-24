import type { CSSProperties } from "react";

/** Text in one font: the letters large, then a line as a screen shows it. */
export function FontSpecimen({
  fontFamily,
  text,
}: {
  /** A generated family name, or undefined until its file is loaded. */
  fontFamily: string | undefined;
  text: string;
}) {
  const style: CSSProperties | undefined = fontFamily
    ? { fontFamily: `"${fontFamily}", var(--font-sans)` }
    : undefined;
  return (
    <div className="grid min-w-0 gap-1" style={style}>
      <p className="truncate text-4xl leading-tight" aria-hidden="true">
        {/* i18n-ignore: a type specimen, hidden from assistive technology */}
        Aa Bb 0123
      </p>
      <p className="line-clamp-2 text-lg leading-snug wrap-anywhere">{text}</p>
    </div>
  );
}
