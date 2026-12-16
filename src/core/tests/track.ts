/**
 * Round 13, O1: the track's width. A test can set a **course type** (one width for the whole course, or a kind of
 * course with its real-world width); else each segment can set its own width; else the *Off the line* lane (a share
 * of the car's width) is the track, as before round 13.
 *
 * Widths are of the whole track, edge to edge (m). The car's edges must stay inside them (O2).
 */
import type { PathKind } from './segments';

export type CourseKind =
  | 'custom' | 'roadLane' | 'fsaeAutocross' | 'fsaeEndurance' | 'sccaAutocross' | 'kartTop' | 'kartLow'
  | 'roadCircuit' | 'shortOval' | 'dragLane' | 'atvTrail' | 'utvTrail';

export interface CourseKindInfo {
  label: string;
  /** The track's width, m. */
  width: number;
  /** A wider start: the straights from the start of the test (a kart circuit's start straight, a circuit's grid), m. */
  start?: number;
  /** Wider turns (a trail's widened corners), m. */
  turns?: number;
  /** Where the figure comes from (shown as a hint). */
  source: string;
}

/**
 * The kinds of course offered, with widths from published rules and guidelines (researched 2026-12-14; see GOALS
 * round 13). Courses with no reliable figure (rally stages, desert racing, mower racing) aren't offered: use Custom.
 */
export const COURSE_KINDS: Record<Exclude<CourseKind, 'custom'>, CourseKindInfo> = {
  roadLane: { label: 'Public road lane', width: 3.6, source: 'A traffic lane is 3.0–3.7 m (10–12 ft); 12 ft (3.66 m) on US freeways (FHWA, state DOTs).' },
  fsaeAutocross: { label: 'FSAE autocross', width: 3.5, source: 'Formula SAE rules: the autocross track is at least 3.5 m wide.' },
  fsaeEndurance: { label: 'FSAE endurance', width: 4.5, source: 'Formula SAE rules: the endurance track is at least 4.5 m wide.' },
  sccaAutocross: { label: 'SCCA autocross', width: 4.6, source: 'SCCA Solo rules: the course is at least 15 ft (4.6 m) wide.' },
  kartTop: { label: 'Kart circuit (top grade)', width: 8, start: 8, source: 'CIK-FIA circuit criteria (new circuits from 2025): the top grade at least 8 m wide, its start straight 8 m.' },
  kartLow: { label: 'Kart circuit (lowest grade)', width: 6, start: 7, source: 'CIK-FIA circuit criteria (new circuits from 2025): the lowest grade at least 6 m wide, its start straight 7 m.' },
  roadCircuit: { label: 'Road circuit', width: 12, start: 15, source: 'FIA circuit list: road circuits about 10–12 m wide; the starting grid at least 15 m.' },
  shortOval: { label: 'Short oval', width: 12, source: 'Short ovals about 12–23 m (39–75 ft) wide (secondary sources): the narrow end.' },
  dragLane: { label: 'Drag strip lane', width: 9, source: 'A drag strip lane about 9 m (30 ft) wide (secondary sources); 18.5–22 m between the walls (FIA).' },
  atvTrail: { label: 'ATV trail', width: 2.4, turns: 4.3, source: 'Wisconsin DNR ATV and UTV Trail Guidelines, Table 5.0: a lightly developed ATV trail 8–12 ft wide (8 ft one-way, 2.4 m), its corners widened to 14–16 ft (4.3 m).' },
  utvTrail: { label: 'UTV / side-by-side trail', width: 3.7, turns: 4.3, source: 'Wisconsin DNR ATV and UTV Trail Guidelines, Table 6.0: a lightly developed UTV trail 12 ft (3.7 m) wide, its corners widened to 14–16 ft (4.3 m).' },
};

export const COURSE_KIND_IDS = Object.keys(COURSE_KINDS) as Exclude<CourseKind, 'custom'>[];

/** A test's course type: when `on`, it sets the width of every segment (`width` for Custom, m). */
export interface CourseType {
  on: boolean;
  kind: CourseKind;
  /** Custom: the width of the whole course, m. */
  width: number;
}

/** The narrowest track width accepted, m (a value below it is taken as unset). */
export const MIN_TRACK_WIDTH = 0.5;

/**
 * The track's width at each segment (m), or undefined where none is set (the *Off the line* lane then counts).
 * In order: the course type when on; else the segment's own width.
 */
export function trackWidths(segs: { path: PathKind; width?: number }[], course?: CourseType | null): (number | undefined)[] {
  const own = (w: number | undefined) => (w !== undefined && Number.isFinite(w) && w >= MIN_TRACK_WIDTH ? w : undefined);
  if (course?.on) {
    if (course.kind === 'custom') {
      const w = own(course.width);
      if (w !== undefined) return segs.map(() => w);
    } else {
      const k = COURSE_KINDS[course.kind];
      if (k) {
        // The start: the straights from the start of the test.
        let startEnd = 0;
        while (k.start !== undefined && startEnd < segs.length && segs[startEnd]!.path === 'straight') startEnd++;
        return segs.map((s, i) => (i < startEnd ? k.start! : s.path !== 'straight' && k.turns !== undefined ? k.turns : k.width));
      }
    }
  }
  return segs.map((s) => own(s.width));
}

/** What sets the track's width: the course type (when on and usable), else the segments. */
export const courseSets = (course?: CourseType | null) =>
  !!course?.on && (course.kind !== 'custom' || (Number.isFinite(course.width) && course.width >= MIN_TRACK_WIDTH));
