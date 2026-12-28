// The icon in front of a row of the Settings tree; decoration only, the label says the same.
import type { ReactNode } from 'react';
import { isNew } from './tree.ts';
import type { Selection } from './tree.ts';

const TRAIN = (
  <>
    <rect x="5" y="3" width="14" height="14" rx="3" />
    <path d="M5 11h14M12 3v8M8 21l2-4M16 21l-2-4M8.5 14h.01M15.5 14h.01" />
  </>
);
const SWITCH = <path d="M6 21V3M6 17c0-6 11-4 11-13M13 7l4-4 4 4" />;
const LIGHT = <path d="M9 18h6M10 21h4M9 15c0-2-3-3-3-7a6 6 0 0 1 12 0c0 4-3 5-3 7z" />;
const SIGNAL = (
  <>
    <rect x="8" y="2" width="8" height="14" rx="4" />
    <path d="M12 16v6M9 22h6M12 6.5h.01M12 11.5h.01" />
  </>
);
const SENSOR = (
  <>
    <circle cx="12" cy="12" r="2" />
    <path d="M8 8a5.7 5.7 0 0 0 0 8M16 8a5.7 5.7 0 0 1 0 8M5 5a9.9 9.9 0 0 0 0 14M19 5a9.9 9.9 0 0 1 0 14" />
  </>
);

/** By the kind: the id up to its colon. Drawn on a 24 by 24 grid. */
const ICONS: Record<string, ReactNode> = {
  hardware: (
    <>
      <rect x="6" y="6" width="12" height="12" rx="2" />
      <path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4" />
    </>
  ),
  driver: <path d="M9 2v5M15 2v5M6 7h12v4a6 6 0 0 1-12 0zM12 17v5" />,
  device: (
    <>
      <rect x="3" y="7" width="18" height="11" rx="2" />
      <path d="M7 7V4M12 7V4M17 7V4M7 14h.01M11 14h6" />
    </>
  ),
  layout: (
    <>
      <rect x="2" y="4" width="20" height="16" rx="8" />
      <rect x="6.5" y="8.5" width="11" height="7" rx="3.5" />
    </>
  ),
  drawing: <path d="M4 20l1-5L16 4l4 4L9 19zM13 7l4 4" />,
  switches: SWITCH,
  switch: SWITCH,
  lights: LIGHT,
  light: LIGHT,
  signals: SIGNAL,
  signal: SIGNAL,
  sensors: SENSOR,
  sensor: SENSOR,
  trains: TRAIN,
  train: TRAIN,
  system: <path d="M3 7h9M18 7h3M3 17h3M12 17h9M15 4v6M9 14v6" />,
  margin: (
    <>
      <circle cx="12" cy="13" r="8" />
      <path d="M12 9v4l3 2M9 2h6" />
    </>
  ),
  pin: (
    <>
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </>
  ),
};

const PLUS = (
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 8v8M8 12h8" />
  </>
);

export function RowIcon({ id }: { id: Selection }) {
  return (
    <svg className="row-icon" viewBox="0 0 24 24" aria-hidden="true">
      {isNew(id) ? PLUS : ICONS[id.split(':')[0]!]}
    </svg>
  );
}
