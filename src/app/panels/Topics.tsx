/**
 * Round 38, step 3: a panel shown one topic at a time, from a column of icons at its side (as Blender's properties),
 * instead of everything in one long scroll. Each topic says what it holds beside its title; its instructions are
 * behind the title's ⓘ (info.tsx). Only the topic shown is built.
 */
import { useEffect, useRef, type ReactNode } from 'react';
import { Icon, type IconName } from '../icons';
import { useInfo } from './info';

export interface Topic<T extends string = string> {
  id: T;
  /** Under its icon: a word or two. */
  short: string;
  /** Its title over the panel (else `short`). */
  title?: string;
  icon: IconName;
  /** What is set now, beside the title. */
  note?: ReactNode;
  /** A count or a mark on its icon. */
  badge?: ReactNode;
  /** Its own title and layout: no title line here. */
  bare?: boolean;
  /** A line in the column before it (a group of its own). */
  apart?: boolean;
  body: () => ReactNode;
}

export function Topics<T extends string>({ topics, active, onPick, label, side = 'left', scrolls = true }: {
  topics: Topic<T>[]; active: T; onPick: (id: T) => void; label: string; side?: 'left' | 'right';
  /** False: the window scrolls (the results). */
  scrolls?: boolean;
}) {
  const t = topics.find((x) => x.id === active) ?? topics[0]!;
  const body = useRef<HTMLDivElement>(null);
  // (A topic starts at its top.)
  useEffect(() => { if (body.current) body.current.scrollTop = 0; }, [t.id]);
  const step = (by: number) => {
    const i = topics.indexOf(t), next = topics[(i + by + topics.length) % topics.length]!;
    onPick(next.id);
    (document.getElementById(`topic-${label}-${next.id}`) as HTMLElement | null)?.focus();
  };
  return (
    <div className={`topics ${side}${scrolls ? '' : ' long'}`}>
      <div className="topic-rail" role="tablist" aria-label={label} aria-orientation="vertical"
        onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); step(1); } else if (e.key === 'ArrowUp') { e.preventDefault(); step(-1); } }}>
        {topics.map((x) => (
          <button key={x.id} id={`topic-${label}-${x.id}`} role="tab" aria-selected={x === t} tabIndex={x === t ? 0 : -1} className={`${x === t ? 'on' : ''}${x.apart ? ' apart' : ''}`}
            title={x.title ?? x.short} onClick={() => onPick(x.id)}>
            <Icon name={x.icon} />
            <span>{x.short}</span>
            {x.badge ? <span className="topic-badge">{x.badge}</span> : null}
          </button>
        ))}
      </div>
      <div className="topic-body" role="tabpanel" aria-label={t.title ?? t.short} ref={body}>
        <TopicBody key={t.id} t={t} />
      </div>
    </div>
  );
}

function TopicBody<T extends string>({ t }: { t: Topic<T> }) {
  const info = useInfo(t.title ?? t.short);
  return (
    <>
      {!t.bare && <header className="topic-head"><h2>{t.title ?? t.short}</h2>{info.mark}{t.note !== undefined && <span className="topic-note">{t.note}</span>}</header>}
      {info.wrap(<div className={t.bare ? undefined : 'topic-content'}>{t.body()}</div>)}
    </>
  );
}
