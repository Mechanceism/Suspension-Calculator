import { beforeEach, describe, expect, it } from 'vitest';
import {
  boxesOf, clampRect, closeWin, defaultLayout, dropAt, dropWin, floatWin, fromDocks, homeOf, isShown, openWin, placeOf, PRESETS, raiseWin, readLayout,
  resetSplit, resizeSplit, showTab, split, stack, stackWith, tiled, withCurves, without, WIN_IDS, layoutOf, GAP, type Layout, type WinId,
  type DropTarget,
} from '../src/app/windows/layout';
import {
  useWindows, defaultWindows, readWindows, updateLayout, layoutNow, setTab, openWindow, closeWindow, toggleWindow, popOut, popIn, winShown, whereIs,
  tileWindow, applyPreset, applyLayout, saveLayout, forgetLayout, layoutForAll, pageBoxes, fillPage, arrange,
} from '../src/app/windows/windowStore';
import { initHistory, undo, redo, resetHistory, useHistory } from '../src/app/history';
import { useApp } from '../src/app/store';

// Round 24's windows, round 38's grid (the user: "a grid layout so any window can be placed any size and anywhere,
// clicked together. That would mean that the viewer is also a window as well").
const PAGE = { x: 0, y: 40, w: 1440, h: 860 }, SIZE = { w: 1440, h: 900 };
const boxes = (l: Layout, auto = 110) => boxesOf(l.tree, PAGE, auto);
const box = (l: Layout, id: WinId, auto = 110) => boxes(l, auto).tiles.find((t) => t.tabs.includes(id))!.rect;
/** Every tile inside the page, none over another, all the room used. */
function tilesFit(l: Layout) {
  const { tiles, splits } = boxes(l);
  const area = [...tiles, ...splits].reduce((a, t) => a + t.rect.w * t.rect.h, 0);
  expect(area).toBeCloseTo(PAGE.w * PAGE.h, 0);
  for (const t of tiles) { expect(t.rect.w).toBeGreaterThan(40); expect(t.rect.h).toBeGreaterThan(40); }
  tiles.forEach((a, i) => tiles.slice(i + 1).forEach((b) => {
    const over = Math.min(a.rect.x + a.rect.w, b.rect.x + b.rect.w) - Math.max(a.rect.x, b.rect.x) > 0.5 && Math.min(a.rect.y + a.rect.h, b.rect.y + b.rect.h) - Math.max(a.rect.y, b.rect.y) > 0.5;
    expect(over).toBe(false);
  }));
}

describe('the grid of windows', () => {
  it('Default is the page as it was: inputs, the view over the motion bar, results', () => {
    const l = defaultLayout();
    expect(box(l, 'inputs')).toEqual({ x: 0, y: 40, w: 350, h: 860 });
    expect(box(l, 'results')).toEqual({ x: 1100, y: 40, w: 340, h: 860 });
    expect(box(l, 'view')).toEqual({ x: 355, y: 40, w: 740, h: 860 - 110 - GAP });
    // The motion bar is as tall as its contents.
    expect(box(l, 'motion', 164).h).toBe(164);
    expect(placeOf(l, 'nodes')).toBe('closed');
    tilesFit(l);
  });

  it('a wider page gives its room to the view; the side panels keep their widths', () => {
    const wide = boxesOf(defaultLayout().tree, { ...PAGE, w: 2400 }).tiles;
    expect(wide.find((t) => t.active === 'inputs')!.rect.w).toBe(350);
    expect(wide.find((t) => t.active === 'view')!.rect.w).toBe(2400 - 350 - 340 - 2 * GAP);
    // On a narrow one the view keeps some room.
    const narrow = boxesOf(defaultLayout().tree, { ...PAGE, w: 700 }).tiles;
    expect(narrow.find((t) => t.active === 'view')!.rect.w).toBeGreaterThan(200);
  });

  it('the view moved elsewhere takes the room left: the panels keep their widths', () => {
    const from = defaultLayout(), l = dropWin(from, 'view', { at: 'left', win: 'inputs' }, box(from, 'inputs'));
    expect(box(l, 'view').x).toBe(0);
    expect(box(l, 'inputs').w).toBe(350);
    expect(box(l, 'results').w).toBe(340);
    expect(box(l, 'motion').w).toBe(420);
  });

  it('any window goes beside any other, on each side, the view too', () => {
    for (const id of WIN_IDS) for (const win of WIN_IDS) for (const at of ['left', 'right', 'top', 'bottom', 'tab'] as const) {
      const from = defaultLayout();
      if (!stackWith(from.tree, win)) continue;
      const l = dropWin(from, id, { at, win } as DropTarget, box(from, win));
      tilesFit(l);
      expect(tiled(l.tree).filter((w) => w === id)).toHaveLength(1);
      if (id === win) { expect(l).toBe(from); continue; }
      const a = box(l, id), b = box(l, win);
      if (at === 'left') expect(a.x + a.w + GAP).toBeCloseTo(b.x, 0);
      if (at === 'right') expect(b.x + b.w + GAP).toBeCloseTo(a.x, 0);
      if (at === 'top') expect(a.y + a.h + GAP).toBeCloseTo(b.y, 0);
      if (at === 'bottom') expect(b.y + b.h + GAP).toBeCloseTo(a.y, 0);
      if (at === 'tab') { expect(a).toEqual(b); expect(stackWith(l.tree, id)!.active).toBe(id); }
    }
  });

  it('two windows on one side, one above the other (what the docks could not do)', () => {
    const l = dropWin(defaultLayout(), 'console', { at: 'bottom', win: 'inputs' }, box(defaultLayout(), 'inputs'));
    expect(box(l, 'inputs').x).toBe(box(l, 'console').x);
    expect(box(l, 'inputs').w).toBe(350);
    expect(box(l, 'console').h).toBeCloseTo(240, -1);
  });

  it('along a side of the page', () => {
    const l = dropWin(defaultLayout(), 'console', { at: 'bottom', win: null }, PAGE);
    expect(box(l, 'console')).toMatchObject({ x: 0, w: 1440 });
    tilesFit(l);
  });

  it('a tab dragged out beside its own tile; the last window of a tile leaves no hole', () => {
    let l = dropWin(defaultLayout(), 'inputs', { at: 'tab', win: 'results' });
    expect(tiled(l.tree)).toEqual(['view', 'motion', 'results', 'inputs']);
    tilesFit(l);
    l = dropWin(l, 'inputs', { at: 'top', win: 'inputs' }, box(l, 'inputs'));
    expect(box(l, 'inputs').y).toBe(40);
    expect(box(l, 'results').y).toBeGreaterThan(200);
    for (const id of ['inputs', 'results', 'motion'] as WinId[]) l = closeWin(l, id);
    expect(l.tree).toEqual(stack('view'));
    expect(closeWin(l, 'view').tree).toBeNull();
    expect(dropWin(closeWin(l, 'view'), 'results', { at: 'left', win: null }).tree).toEqual(stack('results'));
  });

  it('the handles size the two tiles beside them and stop at the smallest', () => {
    const l = defaultLayout(), s = boxes(l).splits.find((x) => x.dir === 'row' && x.i === 0)!;
    expect(box(resizeSplit(l, s.path, 0, 70, s.px), 'inputs').w).toBe(420);
    expect(box(resizeSplit(l, s.path, 0, -900, s.px), 'inputs').w).toBe(90);
    // The motion bar sized by hand stays that size; double-click: as tall as its contents again.
    const m = boxes(l).splits.find((x) => x.dir === 'col')!;
    const tall = resizeSplit(l, m.path, m.i, -60, m.px);
    expect(box(tall, 'motion', 300).h).toBe(170);
    expect(box(resetSplit(tall, m.path, m.i), 'motion', 130).h).toBe(130);
    // Sizing the sides leaves it as tall as its contents.
    expect(box(resizeSplit(l, s.path, 0, 70, s.px), 'motion', 222).h).toBe(222);
  });

  it('dragging: title bars and the middle guide make tabs, sides split, anywhere else floats', () => {
    const l = defaultLayout(), t = boxes(l).tiles, v = box(l, 'view'), mid = { x: v.x + v.w / 2, y: v.y + v.h / 2 };
    const at = (x: number, y: number, id: WinId = 'nodes') => dropAt(t, PAGE, x, y, id);
    expect(at(mid.x, mid.y)).toEqual({ at: 'tab', win: 'view' });
    expect(at(mid.x - 38, mid.y)).toEqual({ at: 'left', win: 'view' });
    expect(at(mid.x, mid.y + 38)).toEqual({ at: 'bottom', win: 'view' });
    expect(at(mid.x, mid.y - 38)).toEqual({ at: 'top', win: 'view' });
    expect(at(1300, 50)).toEqual({ at: 'tab', win: 'results' });
    expect(at(v.x + 10, mid.y)).toEqual({ at: 'left', win: 'view' });
    expect(at(3, 400)).toEqual({ at: 'left', win: null });
    expect(at(700, 895)).toEqual({ at: 'bottom', win: null });
    expect(at(mid.x + 150, mid.y + 100)).toBeNull();
    // Not onto itself, nor over the top bar.
    expect(at(mid.x, mid.y, 'view')).toBeNull();
    expect(at(700, 20)).toBeNull();
  });

  it('floating: in front, kept on the page, put where it last was', () => {
    let l = floatWin(defaultLayout(), 'results', { x: 700, y: 90, w: 400, h: 500 });
    l = floatWin(l, 'inputs', { x: 100, y: 90, w: 400, h: 500 });
    expect(l.floats.inputs!.z).toBeGreaterThan(l.floats.results!.z);
    l = raiseWin(l, 'results');
    expect(l.floats.results!.z).toBeGreaterThan(l.floats.inputs!.z);
    expect(raiseWin(l, 'results')).toBe(l);
    expect(clampRect({ x: 5000, y: -300, w: 50, h: 9000 }, { w: 1280, h: 720 })).toEqual({ x: 1160, y: 40, w: 240, h: 680 });
    const strength = floatWin(defaultLayout(), 'strength', { x: 500, y: 120, w: 600, h: 500 });
    expect(openWin(closeWin(strength, 'strength'), 'strength', SIZE).floats.strength!.rect).toEqual({ x: 500, y: 120, w: 600, h: 500 });
  });

  it('opening: the panels at their places, Optimize and Strength over the view, the results left uncovered', () => {
    const l = defaultLayout();
    for (const id of ['inputs', 'results', 'motion'] as WinId[]) {
      const back = openWin(closeWin(l, id), id, { w: PAGE.w, h: PAGE.h });
      expect(box(back, id).x).toBeCloseTo(box(l, id).x, 0);
      expect(box(back, id).y).toBeCloseTo(box(l, id).y, 0);
    }
    const s = openWin(l, 'strength', SIZE, box(l, 'view')).floats.strength!.rect;
    expect(s.x).toBeGreaterThan(350);
    expect(s.x + s.w).toBeLessThan(1100);
    // Both open: neither title bar hidden under the other.
    const both = openWin(openWin(l, 'strength', SIZE, box(l, 'view')), 'optimize', SIZE, box(l, 'view')).floats;
    expect(both.optimize!.rect.y).not.toBe(both.strength!.rect.y);
    // One behind a tab is brought forward.
    const tabs = showTab(dropWin(l, 'console', { at: 'tab', win: 'results' }), 'results');
    expect(isShown(tabs, 'console')).toBe(false);
    expect(isShown(openWin(tabs, 'console', SIZE), 'console')).toBe(true);
    expect(homeOf(l, 'console')).toEqual({ at: 'bottom', win: 'motion' });
  });

  it('the ready-made layouts all fit and have the view', () => {
    for (const p of PRESETS) {
      const l = p.make();
      tilesFit(l);
      expect(tiled(l.tree)).toContain('view');
      expect(tiled(l.tree)).toEqual(expect.arrayContaining(['inputs', 'results', 'motion']));
    }
    expect(box(PRESETS.find((p) => p.id === 'large')!.make(), 'view').w).toBeGreaterThan(box(defaultLayout(), 'view').w);
  });

  it('a saved layout read back whole; junk, unknown and repeated windows left out', () => {
    let l = dropWin(defaultLayout(), 'nodes', { at: 'left', win: 'view' }, { w: 780, h: 700 });
    l = floatWin(l, 'console', { x: 200, y: 200, w: 500, h: 300 });
    expect(readLayout(JSON.parse(JSON.stringify(l)))).toEqual(l);
    expect(readLayout('nonsense')).toBeNull();
    expect(readLayout({ tree: { kind: 'split', dir: 'row', kids: [stack('view'), { kind: 'stack', tabs: ['view', 'gone', 'inputs'], active: 'gone' }], px: ['x', 200] } })!.tree)
      .toEqual({ kind: 'split', dir: 'row', kids: [stack('view'), stack('inputs')], px: [300, 200] });
    expect(readLayout({ tree: { kind: 'split', kids: 'no' } })!.tree).toBeNull();
  });

  it('a layout from before the grid keeps its docks, sizes and floating windows', () => {
    const l = fromDocks({ wins: { inputs: { place: 'right' }, results: { place: 'right' }, nodes: { place: 'bottom' }, console: { place: 'float', rect: { x: 1, y: 50, w: 400, h: 300 } } }, size: { left: 330, right: 410, bottom: 260 }, active: { right: 'results' } })!;
    expect(stackWith(l.tree, 'inputs')).toEqual({ kind: 'stack', tabs: ['inputs', 'results'], active: 'results' });
    expect(box(l, 'results').w).toBe(410);
    expect(box(l, 'nodes').h).toBe(260);
    expect(l.floats.console!.rect.w).toBe(400);
    tilesFit(l);
    expect(fromDocks(null)).toBeNull();
  });

  it('splits in one direction are joined, with their sizes', () => {
    const l = layoutOf(split('row', [stack('inputs'), 300], [stack('view'), 800]));
    const x = dropWin(l, 'results', { at: 'left', win: 'view' }, { w: 800, h: 800 });
    expect(x.tree).toMatchObject({ kind: 'split', dir: 'row', px: [300, 340, 460] });
    expect(without(x.tree, ['results', 'view'])).toEqual(stack('inputs'));
  });
});

describe('the windows, tab by tab', () => {
  beforeEach(() => useWindows.setState(defaultWindows(), true));

  it('each tab keeps its own layout, until one is used for all', () => {
    setTab('tests');
    updateLayout((l) => closeWin(l, 'results'));
    expect(whereIs(useWindows.getState(), 'results')).toBe('closed');
    setTab('vehicle');
    expect(whereIs(useWindows.getState(), 'results')).toBe('tile');
    setTab('tests');
    layoutForAll();
    setTab('corner');
    expect(whereIs(useWindows.getState(), 'results')).toBe('closed');
  });

  it('a window of its own stays out in every tab and comes back to its place', () => {
    setTab('vehicle');
    popOut('results');
    expect(whereIs(useWindows.getState(), 'results')).toBe('popout');
    const v = pageBoxes(useWindows.getState(), SIZE).tiles.find((t) => t.active === 'view')!.rect;
    expect(v.x + v.w).toBe(1440);
    setTab('tests');
    expect(whereIs(useWindows.getState(), 'results')).toBe('popout');
    popIn('results');
    expect(whereIs(useWindows.getState(), 'results')).toBe('tile');
    expect(layoutNow()).toEqual(defaultLayout());
  });

  it('open, close, toggle and into the grid', () => {
    openWindow('strength');
    expect(whereIs(useWindows.getState(), 'strength')).toBe('float');
    tileWindow('strength');
    expect(whereIs(useWindows.getState(), 'strength')).toBe('tile');
    toggleWindow('strength');
    expect(whereIs(useWindows.getState(), 'strength')).toBe('closed');
    toggleWindow('strength');
    expect(winShown(useWindows.getState(), 'strength')).toBe(true);
    popOut('strength');
    closeWindow('strength');
    expect(whereIs(useWindows.getState(), 'strength')).toBe('closed');
  });

  it('one window fills the page and is put back', () => {
    const was = layoutNow();
    fillPage('results');
    expect(winShown(useWindows.getState(), 'view')).toBe(false);
    expect(winShown(useWindows.getState(), 'results')).toBe(true);
    fillPage('results');
    expect(layoutNow()).toEqual(was);
  });

  it('the curves: a tab behind One corner\'s results, put there once in a layout saved before they had a window', () => {
    const at = (s: ReturnType<typeof useWindows.getState>) => stackWith(s.tabs.corner.tree, 'results')!;
    expect(at(useWindows.getState())).toEqual({ kind: 'stack', tabs: ['results', 'curves'], active: 'results' });
    expect(whereIs(useWindows.getState(), 'curves')).toBe('tile');
    setTab('vehicle');
    expect(whereIs(useWindows.getState(), 'curves')).toBe('closed');
    const old = { tabs: { ...useWindows.getState().tabs, corner: defaultLayout() }, saved: [] };
    const back = readWindows(JSON.parse(JSON.stringify(old)));
    expect(at(back).tabs).toEqual(['results', 'curves']);
    // Closed by the user since: it stays closed.
    expect(at(readWindows(JSON.parse(JSON.stringify({ ...old, curves: true })))).tabs).toEqual(['results']);
    // Behind its tab it takes no room where it has nothing to show.
    expect(withCurves(withCurves(defaultLayout()))).toEqual(withCurves(defaultLayout()));
  });

  it('ready-made layouts and your own, saved by name', () => {
    applyPreset('nodes');
    expect(whereIs(useWindows.getState(), 'nodes')).toBe('tile');
    saveLayout('  mine ');
    applyPreset('two');
    expect(Object.keys(useWindows.getState().popped)).toEqual(['inputs', 'results']);
    applyLayout(useWindows.getState().saved.find((s) => s.name === 'mine')!.layout);
    expect(useWindows.getState().popped).toEqual({});
    expect(whereIs(useWindows.getState(), 'nodes')).toBe('tile');
    // Saved again under the same name: replaced; read back; forgotten.
    saveLayout('mine');
    expect(readWindows(JSON.parse(JSON.stringify(useWindows.getState()))).saved).toHaveLength(1);
    forgetLayout('mine');
    expect(useWindows.getState().saved).toEqual([]);
    expect(readWindows('nonsense')).toEqual(defaultWindows());
  });
});

describe('after the user\'s trial of round 39', () => {
  beforeEach(() => useWindows.setState(defaultWindows(), true));

  it('T1: the motion bar is never taller than its contents: no blank room under it', () => {
    const l = defaultLayout(), m = boxes(l).splits.find((x) => x.dir === 'col')!;
    // Dragged far up: it stops at its contents, and follows them again.
    const tall = resizeSplit(l, m.path, m.i, -400, m.px, 110);
    expect(box(tall, 'motion', 110).h).toBe(110);
    expect(box(tall, 'motion', 160).h).toBe(160);
    // Dragged lower than its contents it stays there (it scrolls), and never above them once they shrink.
    const low = resizeSplit(l, m.path, m.i, 15, m.px, 110);
    expect(box(low, 'motion', 110).h).toBe(95);
    expect(box(low, 'motion', 60).h).toBe(60);
    // A height saved before this.
    const saved = readLayout(JSON.parse(JSON.stringify(resizeSplit(l, m.path, m.i, -400, m.px))))!;
    expect(box(saved, 'motion', 110).h).toBe(110);
    // In a narrow window its rows stack up: the view keeps most of the column, until the bar is sized by hand.
    expect(box(l, 'motion', 600).h).toBeCloseTo((PAGE.h - GAP) * 0.42, 0);
    const n = boxes(l, 600).splits.find((x) => x.dir === 'col')!;
    expect(box(resizeSplit(l, n.path, n.i, -80, n.px, 600), 'motion', 600).h).toBeCloseTo((PAGE.h - GAP) * 0.42 + 80, 0);
    // Without the view beside it (closed, or on another screen) the others take the room.
    const two = layoutOf(split('col', [stack('motion'), 500], [stack('console'), 240]));
    expect(box(two, 'motion', 110).h).toBe(110);
    tilesFit(two);
  });

  it('T2: a window put beside a panel and taken away leaves every size as it was, however often', () => {
    for (const win of ['inputs', 'results'] as const) for (const at of ['left', 'right', 'top', 'bottom'] as const) for (const id of ['console', 'nodes', 'strength'] as const) {
      let l = withCurves(defaultLayout());
      const was = boxes(l).tiles;
      for (let i = 0; i < 4; i++) l = closeWin(dropWin(l, id, { at, win }, box(l, win)), id);
      expect(boxes(l).tiles).toEqual(was);
    }
    // …and the view gives the room, not the panel.
    const l = dropWin(defaultLayout(), 'console', { at: 'right', win: 'inputs' }, box(defaultLayout(), 'inputs'));
    expect(box(l, 'inputs').w).toBe(350);
    expect(box(l, 'results').w).toBe(340);
    tilesFit(l);
  });

  it('T2: a panel sized by hand, moved about and put back keeps its size', () => {
    const l0 = defaultLayout(), s = boxes(l0).splits.find((x) => x.dir === 'row' && x.i === 1)!;
    const l = resizeSplit(l0, s.path, 1, -110, s.px);
    expect(box(l, 'results').w).toBe(450);
    const out = floatWin(l, 'results', { x: 300, y: 100, w: 500, h: 400 });
    expect(box(dropWin(out, 'results', { at: 'right', win: null }, PAGE), 'results').w).toBe(450);
    expect(readLayout(JSON.parse(JSON.stringify(out)))!.sizes).toEqual({ results: { w: 450 } });
  });

  it('T2: the ready-made layouts tried one after another, and Default again: the same page', () => {
    for (const tab of ['corner', 'vehicle', 'optimize', 'aero'] as const) {
      setTab(tab);
      const was = boxes(layoutNow()).tiles;
      for (const p of ['large', 'nodes', 'charts', 'two', 'default'] as const) {
        applyPreset(p);
        // One corner's curves stay in reach in every one.
        expect(whereIs(useWindows.getState(), 'curves')).toBe(tab === 'corner' ? 'tile' : 'closed');
      }
      expect(boxes(layoutNow()).tiles).toEqual(was);
    }
  });

  it('T5: undo and redo put the windows back too, in the same row as the design\'s steps', () => {
    initHistory();
    resetHistory();
    useApp.setState({ workspace: 'vehicle' });
    setTab('vehicle');
    const mass = () => useApp.getState().vehicle.mass.value, was = mass(), start = layoutNow();
    closeWindow('results');
    const closed = layoutNow();
    useApp.getState().setVehicleField('mass', '1234 kg');
    applyPreset('charts');
    expect(mass()).toBe(1234);
    undo();
    expect(layoutNow()).toEqual(closed);
    expect(mass()).toBe(1234);
    undo();
    expect(mass()).toBe(was);
    expect(layoutNow()).toEqual(closed);
    undo();
    expect(layoutNow()).toEqual(start);
    expect(useHistory.getState()).toMatchObject({ canUndo: false, canRedo: true });
    redo(); redo(); redo();
    expect(mass()).toBe(1234);
    expect(whereIs(useWindows.getState(), 'results')).toBe('tile');
    expect(useHistory.getState().canRedo).toBe(false);
  });

  it('T5: a drag is one step; which tab is in front is none; a step in another tab goes there', () => {
    initHistory();
    resetHistory();
    setTab('corner');
    useApp.setState({ workspace: 'corner' });
    updateLayout((l) => showTab(l, 'curves'));
    expect(useHistory.getState().canUndo).toBe(false);
    arrange(() => { for (let i = 0; i < 9; i++) updateLayout((l) => floatWin(l, 'results', { x: 100 + i, y: 80, w: 400, h: 400 })); });
    expect(whereIs(useWindows.getState(), 'results')).toBe('float');
    setTab('tests');
    useApp.setState({ workspace: 'tests' });
    undo();
    expect(useApp.getState().workspace).toBe('corner');
    expect(placeOf(useWindows.getState().tabs.corner, 'results')).toBe('tile');
    expect(useHistory.getState().canUndo).toBe(false);
  });
});
