import type { ReactNode } from 'react';
import { useEffect, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { controlPart } from '../../shared/telemetry-controls.ts';

const icons = {
  detail: (
    <>
      <path d="M24 44C29.5228 44 34.5228 41.7614 38.1421 38.1421C41.7614 34.5228 44 29.5228 44 24C44 18.4772 41.7614 13.4772 38.1421 9.85786C34.5228 6.23858 29.5228 4 24 4C18.4772 4 13.4772 6.23858 9.85786 9.85786C6.23858 13.4772 4 18.4772 4 24C4 29.5228 6.23858 34.5228 9.85786 38.1421C13.4772 41.7614 18.4772 44 24 44Z" />
      <path
        fill="currentColor"
        fillRule="evenodd"
        stroke="none"
        d="M24 11C25.3807 11 26.5 12.1193 26.5 13.5C26.5 14.8807 25.3807 16 24 16C22.6193 16 21.5 14.8807 21.5 13.5C21.5 12.1193 22.6193 11 24 11Z"
      />
      <path d="M24.5 34V20H23.5H22.5M21 34H28" strokeLinecap="round" />
    </>
  ),
  revoke: (
    <>
      <path d="M9 10V44H39V10H9ZM16 10L19.289 4H28.7771L32 10H16Z" />
      <path d="M20 20V33M28 20V33M4 10H44" strokeLinecap="round" />
    </>
  ),
  answer: (
    <>
      <path d="M24 36C35.0457 36 44 24 44 24C44 24 35.0457 12 24 12C12.9543 12 4 24 4 24C4 24 12.9543 36 24 36Z" />
      <path d="M24 29C26.7614 29 29 26.7614 29 24C29 21.2386 26.7614 19 24 19C21.2386 19 19 21.2386 19 24C19 26.7614 21.2386 29 24 29Z" />
    </>
  ),
  'answer-unavailable': (
    <g strokeLinecap="round">
      <path d="M9.85786 18C6.23858 21 4 24 4 24C4 24 12.9543 36 24 36C25.3699 36 26.7076 35.8154 28 35.4921M20.0318 12.5C21.3144 12.1816 22.6414 12 24 12C35.0457 12 44 24 44 24C44 24 41.7614 27 38.1421 30" />
      <path d="M20.3142 20.6211C19.4981 21.5109 19 22.6972 19 23.9998C19 26.7612 21.2386 28.9998 24 28.9998C25.3627 28.9998 26.5981 28.4546 27.5 27.5705" />
      <path d="M42 42L6 6" />
    </g>
  )
} satisfies Record<string, ReactNode>;

export function SurveyRecordAction({
  icon,
  label,
  onClick,
  'data-track': trackId
}: {
  icon: keyof typeof icons;
  label: string;
  onClick?: () => void;
  'data-track': string;
}) {
  const id = useId();
  const [position, setPosition] = useState<{ left: number; top: number; above: boolean } | null>(
    null
  );
  function show(button: HTMLButtonElement) {
    const bounds = button.getBoundingClientRect();
    const above = window.innerHeight - bounds.bottom < 40;
    setPosition({
      left: Math.max(48, Math.min(window.innerWidth - 48, bounds.left + bounds.width / 2)),
      top: above ? bounds.top - 6 : bounds.bottom + 6,
      above
    });
  }
  const hide = () => setPosition(null);
  const open = position !== null;
  useEffect(() => {
    if (!open) return;
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') hide();
    };
    document.addEventListener('keydown', dismissOnEscape);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => {
      document.removeEventListener('keydown', dismissOnEscape);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, [open]);

  return (
    <>
      <button
        className="survey-record-action"
        data-track={trackId}
        data-icon={icon}
        type="button"
        aria-label={label}
        aria-describedby={open ? id : undefined}
        aria-disabled={!onClick || undefined}
        onPointerEnter={(event) => {
          if (event.pointerType === 'mouse') show(event.currentTarget);
        }}
        onPointerLeave={hide}
        onFocus={(event) => {
          if (event.currentTarget.matches(':focus-visible')) show(event.currentTarget);
        }}
        onBlur={hide}
        onClick={() => {
          hide();
          onClick?.();
        }}
      >
        <svg
          viewBox="0 0 48 48"
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          {icons[icon]}
        </svg>
      </button>
      {position &&
        createPortal(
          <div
            id={id}
            role="tooltip"
            data-track={controlPart(trackId, 'hint')}
            className="workspace-help-tooltip survey-action-tooltip"
            style={{
              left: position.left,
              top: position.top,
              transform: position.above ? 'translate(-50%, -100%)' : 'translateX(-50%)'
            }}
          >
            {label}
          </div>,
          document.body
        )}
    </>
  );
}
