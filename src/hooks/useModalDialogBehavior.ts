import { useEffect, useId, useRef } from 'react';
import type React from 'react';

interface DialogStackEntry {
  id: string;
  containerRef: React.RefObject<HTMLDivElement | null>;
  onCloseRef: React.RefObject<() => void>;
  isBusyRef: React.RefObject<boolean>;
  trapFocusRef: React.RefObject<boolean>;
}

const dialogStack: DialogStackEntry[] = [];
let keydownListenerAttached = false;

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  '[href]',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"]):not([disabled])',
].join(', ');

function isElementUnavailable(el: HTMLElement): boolean {
  if (!el.isConnected) return true;
  if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') {
    return true;
  }
  if (el.hasAttribute('hidden') || el.closest('[hidden], [aria-hidden="true"]')) {
    return true;
  }
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') {
      return true;
    }
  }
  return false;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const candidates = Array.from(
    container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
  );
  return candidates.filter((el) => !isElementUnavailable(el) && el.tabIndex >= 0);
}

function focusElementSafely(el: HTMLElement | null | undefined): boolean {
  if (!el || typeof el.focus !== 'function' || !el.isConnected) return false;
  el.focus({ preventScroll: true });
  return typeof document !== 'undefined' && document.activeElement === el;
}

function focusInitialInsideDialog(
  container: HTMLElement,
  options: {
    initialFocusRef?: React.RefObject<HTMLElement | null>;
    preferSafeInitialFocus: boolean;
  }
) {
  const explicitTarget = options.initialFocusRef?.current;
  if (
    explicitTarget &&
    container.contains(explicitTarget) &&
    !isElementUnavailable(explicitTarget)
  ) {
    if (focusElementSafely(explicitTarget)) return;
  }

  const autoFocusTargets = Array.from(
    container.querySelectorAll<HTMLElement>('[data-autofocus], [autofocus]')
  );
  for (const el of autoFocusTargets) {
    if (!isElementUnavailable(el) && el.getAttribute('data-destructive') !== 'true') {
      if (focusElementSafely(el)) return;
    }
  }

  const focusables = getFocusableElements(container);
  const nonDestructive = focusables.filter(
    (el) => el.getAttribute('data-destructive') !== 'true'
  );

  if (options.preferSafeInitialFocus) {
    const safeCancelOrExplicit = nonDestructive.find(
      (el) => el.getAttribute('data-dialog-safe-initial') === 'true'
    );
    if (safeCancelOrExplicit && focusElementSafely(safeCancelOrExplicit)) return;

    const firstSafeField = nonDestructive.find((el) =>
      ['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName)
    );
    if (firstSafeField && focusElementSafely(firstSafeField)) return;

    if (nonDestructive[0] && focusElementSafely(nonDestructive[0])) return;
  } else {
    const firstField = nonDestructive.find((el) =>
      ['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName)
    );
    if (firstField && focusElementSafely(firstField)) return;

    if (nonDestructive[0] && focusElementSafely(nonDestructive[0])) return;
    if (focusables[0] && focusElementSafely(focusables[0])) return;
  }

  focusElementSafely(container);
}

function restoreFocusAfterClose(
  previousEl: HTMLElement | null,
  closedContainer: HTMLElement | null
) {
  if (typeof document === 'undefined') return;

  const top = dialogStack[dialogStack.length - 1];
  if (top) {
    const topContainer = top.containerRef.current;
    if (topContainer) {
      if (
        previousEl &&
        previousEl.isConnected &&
        topContainer.contains(previousEl) &&
        !isElementUnavailable(previousEl)
      ) {
        previousEl.focus({ preventScroll: true });
        return;
      }
      const active = document.activeElement as HTMLElement | null;
      if (!active || !topContainer.contains(active)) {
        focusInitialInsideDialog(topContainer, { preferSafeInitialFocus: false });
      }
      return;
    }
  }

  const active = document.activeElement as HTMLElement | null;
  const focusWasLostOrInClosed =
    !active ||
    active === document.body ||
    active === document.documentElement ||
    (closedContainer !== null && closedContainer.contains(active));

  if (!focusWasLostOrInClosed) {
    return;
  }

  if (previousEl && !isElementUnavailable(previousEl)) {
    previousEl.focus({ preventScroll: true });
    return;
  }

  const fallbackTarget =
    document.querySelector<HTMLElement>('[data-nw-main-focus]') ??
    document.querySelector<HTMLElement>('main');
  if (fallbackTarget && fallbackTarget.isConnected) {
    if (!fallbackTarget.hasAttribute('tabindex')) {
      fallbackTarget.setAttribute('tabindex', '-1');
    }
    fallbackTarget.focus({ preventScroll: true });
  }
}

function handleGlobalDialogKeyDown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing) return;

  const top = dialogStack[dialogStack.length - 1];
  if (!top) return;

  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    if (top.isBusyRef.current) {
      return;
    }
    top.onCloseRef.current();
    return;
  }

  if (event.key === 'Tab' && top.trapFocusRef.current) {
    const container = top.containerRef.current;
    if (!container) return;

    const focusables = getFocusableElements(container);
    if (focusables.length === 0) {
      event.preventDefault();
      focusElementSafely(container);
      return;
    }

    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement as HTMLElement | null;

    if (!active || !container.contains(active)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus({ preventScroll: true });
      return;
    }

    if (event.shiftKey) {
      if (active === first || active === container) {
        event.preventDefault();
        last.focus({ preventScroll: true });
      }
    } else if (active === last) {
      event.preventDefault();
      first.focus({ preventScroll: true });
    }
  }
}

function syncGlobalListener() {
  if (typeof document === 'undefined') return;
  if (dialogStack.length > 0 && !keydownListenerAttached) {
    document.addEventListener('keydown', handleGlobalDialogKeyDown);
    keydownListenerAttached = true;
  } else if (dialogStack.length === 0 && keydownListenerAttached) {
    document.removeEventListener('keydown', handleGlobalDialogKeyDown);
    keydownListenerAttached = false;
  }
}

function pushDialogEntry(entry: DialogStackEntry) {
  const existingIdx = dialogStack.findIndex((item) => item.id === entry.id);
  if (existingIdx !== -1) {
    dialogStack.splice(existingIdx, 1);
  }
  dialogStack.push(entry);
  syncGlobalListener();
}

function removeDialogEntry(id: string) {
  const idx = dialogStack.findIndex((item) => item.id === id);
  if (idx !== -1) {
    dialogStack.splice(idx, 1);
  }
  syncGlobalListener();
}

export function getActiveModalDialogCount(): number {
  return dialogStack.length;
}

export interface UseModalDialogBehaviorOptions {
  open: boolean;
  onClose: () => void;
  isBusy?: boolean;
  trapFocus?: boolean;
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  preferSafeInitialFocus?: boolean;
}

export function useModalDialogBehavior({
  open,
  onClose,
  isBusy = false,
  trapFocus = true,
  initialFocusRef,
  preferSafeInitialFocus = false,
}: UseModalDialogBehaviorOptions) {
  const id = useId();
  const titleId = `nw-dialog-title-${id}`;
  const descriptionId = `nw-dialog-desc-${id}`;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const isBusyRef = useRef(isBusy);
  isBusyRef.current = isBusy;

  const trapFocusRef = useRef(trapFocus);
  trapFocusRef.current = trapFocus;

  const initialFocusRefRef = useRef(initialFocusRef);
  initialFocusRefRef.current = initialFocusRef;

  const preferSafeRef = useRef(preferSafeInitialFocus);
  preferSafeRef.current = preferSafeInitialFocus;

  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;

    const active =
      typeof document !== 'undefined'
        ? (document.activeElement as HTMLElement | null)
        : null;
    previousFocusRef.current =
      active && active !== document.body && active !== document.documentElement
        ? active
        : null;

    const entry: DialogStackEntry = {
      id,
      containerRef,
      onCloseRef,
      isBusyRef,
      trapFocusRef,
    };
    pushDialogEntry(entry);

    if (containerRef.current) {
      focusInitialInsideDialog(containerRef.current, {
        initialFocusRef: initialFocusRefRef.current,
        preferSafeInitialFocus: preferSafeRef.current,
      });
    }

    const capturedContainer = containerRef.current;
    return () => {
      removeDialogEntry(id);
      const prevEl = previousFocusRef.current;
      previousFocusRef.current = null;
      restoreFocusAfterClose(prevEl, capturedContainer);
    };
  }, [open, id]);

  return {
    containerRef,
    titleId,
    descriptionId,
  };
}
