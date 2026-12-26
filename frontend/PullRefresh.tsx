import { useEffect, useRef } from 'react';
import './pull-refresh.css';

export function hasOpenDialog() {
  return Array.from(document.querySelectorAll('dialog[open], [aria-modal=true]')).some(
    (dialog) => dialog.getClientRects().length > 0 && getComputedStyle(dialog).visibility === 'visible'
  );
}

export function PullRefresh({
  scope,
  onRefresh,
  canRefresh
}: {
  scope: string;
  canRefresh?: () => boolean;
  onRefresh: () => Promise<unknown>;
}) {
  const marker = useRef<HTMLSpanElement>(null);
  const action = useRef({ onRefresh, canRefresh });
  action.current = { onRefresh, canRefresh };
  useEffect(() => {
    const indicator = marker.current;
    if (
      !indicator ||
      !navigator.maxTouchPoints ||
      !window.CSS?.supports('overscroll-behavior-y', 'contain')
    )
      return;
    const threshold = 72;
    let start: Touch | undefined;
    let distance = 0;
    let pending = false;
    const reset = () => {
      document.removeEventListener('touchmove', move);
      start = undefined;
      distance = 0;
      indicator.removeAttribute('style');
      indicator.removeAttribute('data-busy');
    };
    const begin = (event: TouchEvent) => {
      if (pending) return;
      reset();
      const target = event.target;
      if (
        event.defaultPrevented ||
        action.current.canRefresh?.() === false ||
        event.touches.length !== 1 ||
        window.scrollY > 0 ||
        !(target instanceof HTMLElement || target instanceof SVGElement) ||
        !target.closest(scope)
      )
        return;
      if (
        target.closest(
          'input,textarea,select,button,a,canvas,[contenteditable=true],[draggable=true],[role=dialog],[role=listbox],[role=slider]'
        ) ||
        hasOpenDialog() ||
        window.getSelection()?.isCollapsed === false ||
        (window.visualViewport?.scale ?? 1) > 1
      )
        return;
      for (
        let node = target.parentElement;
        node && node !== document.body;
        node = node.parentElement
      ) {
        if (node.scrollTop > 0 || node.scrollLeft !== 0) return;
      }
      start = event.touches[0];
      document.addEventListener('touchmove', move, { passive: false });
    };
    const move = (event: TouchEvent) => {
      if (!start) return;
      const touch = event.touches[0];
      if (
        event.defaultPrevented ||
        !event.cancelable ||
        event.touches.length !== 1 ||
        touch.identifier !== start.identifier ||
        window.scrollY > 0
      )
        return reset();
      const offset = touch.clientY - start.clientY;
      if (offset <= 0 || Math.abs(touch.clientX - start.clientX) > offset) return reset();
      event.preventDefault();
      distance = offset;
      indicator.style.opacity = String(Math.min(1, distance / threshold));
      indicator.style.transform = 'translateY(' + Math.min(56, distance * 0.7) + 'px)';
    };
    const end = async () => {
      if (!start) return;
      if (distance < threshold || action.current.canRefresh?.() === false || hasOpenDialog())
        return reset();
      pending = true;
      start = undefined;
      document.removeEventListener('touchmove', move);
      indicator.dataset.busy = 'true';
      try {
        await action.current.onRefresh();
      } finally {
        pending = false;
        reset();
      }
    };
    const root = document.documentElement;
    root.classList.add('pull-enabled');
    document.addEventListener('touchstart', begin, { passive: true });
    document.addEventListener('touchend', end);
    document.addEventListener('touchcancel', reset);
    return () => {
      root.classList.remove('pull-enabled');
      document.removeEventListener('touchstart', begin);
      document.removeEventListener('touchmove', move);
      document.removeEventListener('touchend', end);
      document.removeEventListener('touchcancel', reset);
    };
  }, [scope]);
  return <span className="pull-refresh" aria-hidden="true" ref={marker} />;
}
