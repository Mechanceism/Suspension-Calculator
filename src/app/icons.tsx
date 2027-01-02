/**
 * Round 38: the app's own icons, drawn for what they stand for (a wishbone, a coilover, a rack…), one line weight, on
 * a 20 × 20 grid. They take the text's colour.
 */
import type { ReactNode } from 'react';

const P: Record<string, ReactNode> = {
  // A part under a pointer.
  inspector: <><path d="M3 4.5h9M3 8.5h6M3 12.5h4" /><path d="M10.5 8.5l6.5 3-2.8 1-1 2.9z" /></>,
  // Four corners, one filled.
  corner: <><path d="M10 4v12M5.5 5.5h9M5.5 14.5h9" /><rect x="3" y="3.5" width="3" height="4.5" rx="1" fill="currentColor" /><rect x="14" y="3.5" width="3" height="4.5" rx="1" /><rect x="3" y="12" width="3" height="4.5" rx="1" /><rect x="14" y="12" width="3" height="4.5" rx="1" /></>,
  // A wishbone.
  hardpoints: <><path d="M4 4.5L15 10 4 15.5" /><circle cx="4" cy="4.5" r="1.6" /><circle cx="4" cy="15.5" r="1.6" /><circle cx="15.5" cy="10" r="1.8" /></>,
  spring: <path d="M6 2.5h8M6 17.5h8M13 2.5L7 5.2l6 2.4-6 2.4 6 2.4-6 2.4 4.5 2.7" />,
  damper: <><path d="M10 1.5v5M10 13.5v5M7.5 18.5h5M7.5 1.5h5" /><rect x="6.5" y="6.5" width="7" height="8" rx="1" /><path d="M6.5 9.5h7" /></>,
  steering: <><circle cx="10" cy="10" r="7.2" /><circle cx="10" cy="10" r="1.8" /><path d="M8.2 10H2.8M11.8 10h5.4M10 11.8v5.4" /></>,
  tire: <><circle cx="10" cy="10" r="7.5" /><circle cx="10" cy="10" r="4" /><path d="M10 6v2.4M13.8 8.8l-2.2.7M12.4 13.2L11 11.4M7.6 13.2L9 11.4M6.2 8.8l2.2.7" /></>,
  locks: <><rect x="4.5" y="9" width="11" height="8" rx="1.4" /><path d="M7 9V6.5a3 3 0 016 0V9M10 12v2" /></>,
  keydims: <><path d="M2.5 14.5h15M2.5 12v5M17.5 12v5M4.8 12.7L2.8 14.5l2 1.8M15.2 12.7l2 1.8-2 1.8" /><path d="M5 9l1.6-4h6.8L15 9z" /></>,
  // The whole car, from the side.
  vehicle: <><path d="M2 12.5V10l2.8-.8L7 5.5h5.5L15 9l3 1v2.5h-1.6M12.2 12.5H7.8M3.6 12.5H2" /><circle cx="5.7" cy="13" r="2" /><circle cx="14.3" cy="13" r="2" /></>,
  grip: <><path d="M2.5 17V3M2.5 17h15" /><path d="M2.5 17C5 7 7 5 9.5 5s5 2.3 8 3" /></>,
  aero: <><path d="M2.5 6.5h9.2a2.2 2.2 0 10-2-3.1M2.5 10h12.6a2.4 2.4 0 11-2.2 3.4M2.5 13.5h6a1.9 1.9 0 11-1.7 2.7" /></>,
  ride: <><path d="M2.5 17.5h15" /><path d="M4 9V6.5l3-2.5h6l3 2.5V9z" /><path d="M10 10.5v5M8.3 12L10 10.3 11.7 12M8.3 14.2l1.7 1.6 1.7-1.6" /></>,
  powertrain: <><path d="M5 7h7l1.5 2H16v6h-2.5L12 16.5H7L5 14.5z" /><path d="M7 7V4.5h4V7M5 9.5H2.8v3.6H5M18 10v4M16 12h2" /></>,
  brakes: <><circle cx="9" cy="10" r="6.6" /><circle cx="9" cy="10" r="2.2" /><path d="M13.5 4.2l2.6-1a9.6 9.6 0 010 13.6l-2.6-1" /></>,
  shared: <><path d="M3 15.5l2.2-7.7a2 2 0 011.9-1.4h5.8a2 2 0 011.9 1.4l2.2 7.7" /><circle cx="3" cy="16" r="1.4" /><circle cx="17" cy="16" r="1.4" /></>,
  tow: <><rect x="8" y="5" width="9.5" height="7.5" rx="1" /><path d="M8 11H3.5a1.4 1.4 0 11-1-2.4" /><circle cx="13" cy="14.5" r="2" /></>,
  shimmy: <><rect x="7.5" y="3" width="5" height="10" rx="2" /><path d="M4.5 5c-1.4 2-1.4 4 0 6M15.5 5c1.4 2 1.4 4 0 6M2.5 17.5l2-2 2.5 2 3-2 3 2 2.5-2 2 2" /></>,
  // Tests.
  tests: <><path d="M4 17.5V3M4 3.8c4-2 7 2 12 0v7c-5 2-8-2-12 0" /></>,
  driver: <><circle cx="10" cy="6.5" r="3.6" /><path d="M6.4 6.5h7.2M3.5 17.5c.6-3.8 3-5.6 6.5-5.6s5.9 1.8 6.5 5.6" /></>,
  road: <><path d="M6.5 3L3 17.5M13.5 3L17 17.5M10 3.5v2.5M10 8.7v2.8M10 14.2v3" /></>,
  segments: <><path d="M3 16.5c0-6 4-3 6-6.5S9 4 13 4" /><circle cx="3" cy="16.5" r="1.5" /><circle cx="14.5" cy="4" r="1.5" /><path d="M12 11.5h5.5M12 14.5h5.5M12 17.5h3.5" /></>,
  rules: <><rect x="4" y="3.5" width="12" height="14" rx="1.5" /><path d="M7.5 3.5V2h5v1.5M6.8 8.6l1.2 1.2 2-2.3M6.8 13.2L8 14.4l2-2.3M12 8.8h2M12 13.5h2" /></>,
  // Results.
  all: <path d="M3 4.5h14M3 8.2h14M3 11.8h14M3 15.5h14" />,
  strength: <><path d="M3 13.5h14M10 13.5V17M6.5 17h7" /><path d="M10 3v7M7.5 7.6L10 10.2l2.5-2.6" /></>,
  body: <><path d="M3.5 13L5 8h10l1.5 5z" transform="rotate(-8 10 10)" /><path d="M2.5 17h15M16 3.5a7 7 0 011.5 3.5M17.8 4.8l-.3 2.3-2.2-.5" /></>,
  transfer: <><path d="M3 6.5h11M11.5 4l2.7 2.5L11.5 9M17 13.5H6M8.5 11l-2.7 2.5L8.5 16" /></>,
  // Round 44: the design map (Results tab).
  map: <><rect x="3" y="3" width="14" height="14" rx="1.5" /><path d="M3 7.7h14M3 12.3h14M7.7 3v14M12.3 3v14" /></>,
  corners: <><rect x="3" y="3" width="6" height="6" rx="1" /><rect x="11" y="3" width="6" height="6" rx="1" /><rect x="3" y="11" width="6" height="6" rx="1" /><rect x="11" y="11" width="6" height="6" rx="1" /></>,
  // Optimize.
  goals: <><circle cx="10" cy="10" r="7.2" /><circle cx="10" cy="10" r="3.6" /><circle cx="10" cy="10" r=".8" fill="currentColor" /></>,
  limits: <path d="M4 3v14M16 3v14M6.5 10h7M8.5 7.8L6.3 10l2.2 2.2M11.5 7.8l2.2 2.2-2.2 2.2" />,
  cases: <><path d="M10 10V3M10 10l5.8 3.6M10 10l-5.8 3.6" /><path d="M8.3 4.8L10 3l1.7 1.8M13.7 14.2l2.3-.5-.5-2.3M6.3 14.2l-2.3-.5.5-2.3" /></>,
  search: <><circle cx="8.6" cy="8.6" r="5.6" /><path d="M12.8 12.8l4.7 4.7" /></>,
  pin: <><path d="M7 2.8h6M8 2.8v5l-2.5 3h9L12 7.8v-5M10 10.8v6.4" /></>,
  undo: <path d="M7 4L3.5 7.5 7 11M4 7.5h8a4.5 4.5 0 010 9H8" />,
  redo: <path d="M13 4l3.5 3.5L13 11M16 7.5H8a4.5 4.5 0 000 9h4" />,
};
/** The app's mark: a wheel on its two arms (the app's icon without its tile). */
export function Logo({ size = 20 }: { size?: number }) {
  return (
    <svg className="logo" viewBox="3 5.5 27.5 21" width={size * 1.31} height={size} fill="none" aria-hidden>
      <circle cx="20" cy="16" r="9" stroke="var(--accent)" strokeWidth="3" />
      <path d="M4 10 L17 12 M4 22 L17 20" stroke="#36c2b4" strokeWidth="2.6" strokeLinecap="round" />
    </svg>
  );
}

export type IconName = keyof typeof P & string;

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg className="icon" viewBox="0 0 20 20" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {P[name]}
    </svg>
  );
}
