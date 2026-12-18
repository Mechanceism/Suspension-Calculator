// Round 16, R1 (the user: snapshots of one project share a name and can't be told apart in the import window): the
// file's saved time beside it, in the drop window (each row, the Main file list) and the Import window's heading.
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useApp, pickDesign, defaultDesign } from '../src/app/store';
import { serializeProject } from '../src/app/project';
import { dropKind, defaultRows, fileTime, timeText, readFileTime } from '../src/app/dropImport';
import { takenText } from '../src/app/snapshots';
import { DropDialog } from '../src/app/panels/DropImport';
import { ImportDialog } from '../src/app/panels/FileMenu';

const saved = (name: string, at: string) => {
  const f = serializeProject(pickDesign({ ...useApp.getState(), ...defaultDesign() } as never), name, { tests: false }) as unknown as Record<string, unknown>;
  return new File([JSON.stringify({ ...f, savedAt: at })], `${name}.susp.json`, { lastModified: Date.UTC(2020, 0, 1) });
};
const A = '2026-12-17T05:47:00.000Z', B = '2026-12-17T19:02:00.000Z';

describe('the saved time of an imported file (R1)', () => {
  it('the savedAt it holds; else the file’s own date, marked; else nothing', () => {
    const f = new File(['x'], 'a.tir', { lastModified: Date.UTC(2026, 11, 16, 12, 0) });
    expect(fileTime(f, A)).toEqual({ at: A });
    expect(fileTime(f, undefined)).toEqual({ at: new Date(Date.UTC(2026, 11, 16, 12, 0)).toISOString(), atFile: true });
    expect(fileTime(f, 'not a date').atFile).toBe(true);
    expect(fileTime(new File(['x'], 'b', { lastModified: 0 }), undefined)).toEqual({});
    expect(timeText({ at: A })).toBe(takenText(A, 1));
    expect(timeText({ at: A, atFile: true })).toBe(`${takenText(A, 1)} (file date)`);
    expect(timeText({})).toBe('');
  });

  it('read with the file’s kind: a project its savedAt, a text file its date', async () => {
    expect(await dropKind(saved('Visceral 2', A))).toMatchObject({ kind: 'project', at: A });
    expect(await readFileTime(saved('Visceral 2', B))).toEqual({ at: B });
    const unknown = await dropKind(new File(['hello'], 'notes.txt'));
    expect(unknown.at).toBeUndefined();
  });

  it('the drop window: under each file and in the Main file list, so two files of one name are told apart', async () => {
    const files = [saved('Visceral 2', A), saved('Visceral 2', B)];
    const found = await Promise.all(files.map(async (file) => ({ file, ...(await dropKind(file)) })));
    const html = renderToStaticMarkup(createElement(DropDialog, { rows: defaultRows(found, false), parts: { model: false, tests: false }, setRows: () => {} }));
    for (const at of [A, B]) {
      expect(html).toContain(`Saved ${takenText(at, 1)}`);
      expect(html).toContain(`Visceral 2.susp.json · ${takenText(at, 1)}</option>`);
    }
  });

  it('the Import window: under its heading, when known', () => {
    const file = saved('Visceral 2', A);
    const html = renderToStaticMarkup(createElement(ImportDialog, { file, part: 'all', parts: { model: false, tests: false }, at: { at: A } }));
    expect(html).toContain(`Saved ${takenText(A, 1)}`);
    const plain = renderToStaticMarkup(createElement(ImportDialog, { file, part: 'all', parts: { model: false, tests: false } }));
    expect(plain).not.toContain('import-time');
    const tire = renderToStaticMarkup(createElement(ImportDialog, { file, part: 'tire', parts: { model: false, tests: false }, at: { at: A, atFile: true } }));
    expect(tire).toContain(`File date ${takenText(A, 1)}`);
  });
});
