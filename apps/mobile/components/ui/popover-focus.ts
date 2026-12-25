const TEXT_FIELDS = new Set(['INPUT', 'TEXTAREA']);

/** Web only: moves focus into an opened popover; the result hands it back on close. */
export function focusPopover(content: HTMLElement): () => void {
  const opener = document.activeElement as HTMLElement | null;
  if (!content.contains(opener) && !TEXT_FIELDS.has(opener?.tagName ?? '')) {
    content.focus({ preventScroll: true });
  }
  return () => {
    const active = document.activeElement;
    if (!active || active === document.body || content.contains(active)) {
      opener?.focus({ preventScroll: true });
    }
  };
}

/** Web only: listens to keyup, as dialogs do, so one Escape closes only the popover. */
export function closeOnEscape(close: () => void): () => void {
  const onKeyUp = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    close();
  };
  document.addEventListener('keyup', onKeyUp, true);
  return () => document.removeEventListener('keyup', onKeyUp, true);
}
