/** Shell shortcuts must not interrupt editing or a higher-priority overlay. */
export function shouldHandleStudioShortcut(event: KeyboardEvent, key: string) {
  if (
    event.defaultPrevented ||
    event.repeat ||
    event.isComposing ||
    event.altKey ||
    event.shiftKey ||
    !(event.metaKey || event.ctrlKey) ||
    event.key.toLowerCase() !== key
  )
    return false;
  const target = event.target;
  if (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.closest(
        'input, textarea, select, [contenteditable="true"], [role="textbox"], [role="dialog"], [role="alertdialog"], [role="menu"]',
      ))
  )
    return false;
  return !document.querySelector(
    '[role="dialog"][data-open], [role="alertdialog"][data-open], [role="menu"][data-open]',
  );
}
