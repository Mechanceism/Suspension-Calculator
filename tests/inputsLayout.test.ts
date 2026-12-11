import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { VehicleSidebar } from '../src/app/panels/VehiclePanels';

// Round 8: the Inputs tabs, less cluttered.
describe('Vehicle → Inputs', () => {
  it('has no Corners section (J1: the Corner page has the corner box)', () => {
    const h = renderToStaticMarkup(createElement(VehicleSidebar, { model: null }));
    expect(h).toContain('<summary><span>Vehicle</span>');
    expect(h).not.toContain('<summary><span>Corners</span>');
    expect(h).not.toContain('Front left / right same dimensions');
  });
});

describe('the Optimize menu beside the left panel (J2)', () => {
  it('is placed from the left panel\'s width, which the app keeps in --left-w as the panel is resized', async () => {
    const { readFileSync } = await import('node:fs');
    const css = readFileSync('src/app/styles.css', 'utf8');
    const rule = /\.optimize-menu-panel \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(rule).toContain('position: fixed');
    expect(rule).toMatch(/left: calc\(var\(--left-w/);
    expect(rule).toMatch(/bottom: \d+px/);
    expect(readFileSync('src/app/App.tsx', 'utf8')).toMatch(/\['--left-w' as string\]: `\$\{leftW\}px`/);
  });
});
