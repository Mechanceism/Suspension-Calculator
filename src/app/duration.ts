/** A time span in words: "40 s", "3 min 10 s", "1 h 5 min". */
export function durationText(s: number): string {
  const t = Math.max(0, Math.round(s));
  return t < 60 ? `${t} s` : t < 3600 ? `${Math.floor(t / 60)} min${t % 60 && t < 600 ? ` ${t % 60} s` : ''}` : `${Math.floor(t / 3600)} h${Math.round((t % 3600) / 60) ? ` ${Math.round((t % 3600) / 60)} min` : ''}`;
}
