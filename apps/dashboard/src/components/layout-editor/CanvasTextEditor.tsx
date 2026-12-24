import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { LayoutPlacement } from "../../api/types";
import { layoutTextStyle } from "./layoutPrimitiveStyle";

/** The longest text that a Layout can store. */
const MAX_TEXT = 4000;

/**
 * Edits text where it sits on the canvas. The canvas keeps drawing the same
 * text without showing it, so auto-fit text has its fitted size here too.
 */
export function CanvasTextEditor({
  item,
  text,
  onChange,
  onDone,
}: {
  item: LayoutPlacement;
  text: string;
  onChange: (text: string) => void;
  onDone: () => void;
}) {
  const { t } = useTranslation("layouts");
  const input = useRef<HTMLTextAreaElement>(null);
  const [fittedSize, setFittedSize] = useState<string>();
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
    input.current?.select();
  }, []);
  useLayoutEffect(() => {
    const drawn = window.document.querySelector<HTMLElement>(
      `[data-layout-text="${item.id}"]`,
    );
    if (drawn && item.primitive?.autoFit)
      setFittedSize(getComputedStyle(drawn).fontSize);
    const element = input.current;
    if (!element) return;
    // The text area is as tall as its text, so the box can align it.
    element.style.height = "0";
    element.style.height = `${element.scrollHeight}px`;
  }, [fittedSize, item, text]);
  if (!item.primitive) return null;
  const style = layoutTextStyle(item.primitive);
  return (
    <div
      data-canvas-text-editor
      className="pointer-events-auto absolute z-10"
      style={{
        left: item.x,
        top: item.y,
        width: item.width,
        height: item.height,
        transform: item.rotation ? `rotate(${item.rotation}deg)` : undefined,
      }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div
        style={{
          ...style.box,
          background: "transparent",
          borderColor: "transparent",
          overflow: "visible",
        }}
      >
        <textarea
          ref={input}
          aria-label={t("editor.textEditorLabel", { name: item.name })}
          value={text}
          maxLength={MAX_TEXT}
          rows={1}
          spellCheck
          className="m-0 block w-full resize-none border-0 bg-transparent p-0 outline-none select-text"
          style={{
            ...style.text,
            display: "block",
            fontSize: fittedSize ?? style.text.fontSize,
          }}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onDone}
          onKeyDown={(event) => {
            // Enter and Escape belong to the input method while it composes.
            if (event.nativeEvent.isComposing) return;
            const command = event.ctrlKey || event.metaKey;
            if (
              event.key === "Escape" ||
              (command && event.key === "Enter") ||
              // The save shortcut also takes the text that is being typed.
              (command && event.key.toLowerCase() === "s")
            ) {
              if (event.key !== "s" && event.key !== "S")
                event.preventDefault();
              onDone();
            }
          }}
        />
      </div>
    </div>
  );
}
