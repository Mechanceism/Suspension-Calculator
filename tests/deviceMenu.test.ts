import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { autoWorkers, workersFor, setPoolSize, autoRamCapGB, workersInCap, ramCapFor } from '../src/app/workerPool';
import { runMemoBudget } from '../src/app/runMemo';
import * as pool from '../src/app/workerPool';
import { useDevice } from '../src/app/device';
import { searchBatch, setSearchBatch, setRateBatch, useLoop, SEARCH_BATCH_CHOICES, RATE_BATCH_CHOICES } from '../src/app/testOptimize';
import { useApp } from '../src/app/store';
import { DeviceMenu } from '../src/app/panels/DeviceMenu';

describe('round 14, P1: the Device menu', () => {
  it('Auto: half the threads (round 19: no longer at least 8)', () => {
    expect(autoWorkers(24)).toBe(12);
    expect(autoWorkers(32)).toBe(16);
    expect(autoWorkers(16)).toBe(8);
    expect(autoWorkers(8)).toBe(4);
    expect(autoWorkers(4)).toBe(2);
    expect(autoWorkers(2)).toBe(1);
    expect(autoWorkers(1)).toBe(1);
    // A number asked for: at most the threads.
    expect(workersFor(0, 24)).toBe(12);
    expect(workersFor(20, 24)).toBe(20);
    expect(workersFor(40, 24, 64)).toBe(24);
  });

  it('the memory cap: Auto half what the browser reports (as the browser rounds and caps it), the workers within 80 % of it', () => {
    expect(autoRamCapGB(8)).toBe(4);
    expect(autoRamCapGB(2)).toBe(1);
    // About 150 MB a worker: 4 GB holds 21, 1 GB 5, 32 GB plenty.
    expect(workersInCap(4)).toBe(21);
    expect(workersInCap(1)).toBe(5);
    expect(workersFor(40, 24, 4)).toBe(21);
    expect(workersFor(0, 24, 1)).toBe(5);
    expect(workersFor(0, 24, 32)).toBe(12);
    expect(ramCapFor(0)).toBe(autoRamCapGB());
    expect(ramCapFor(32)).toBe(32);
    // The setting reaches the pool and the remembered runs' budget (live bindings).
    const was = useDevice.getState().ramCap;
    try {
      useDevice.getState().setRamCap(1);
      expect(pool.RAM_CAP_GB).toBe(1);
      expect(pool.POOL_SIZE).toBeLessThanOrEqual(5);
      expect(runMemoBudget()).toBeCloseTo(0.1 * 2 ** 30, 0);
      useDevice.getState().setRamCap(32);
      expect(pool.RAM_CAP_GB).toBe(32);
      expect(renderToStaticMarkup(createElement(DeviceMenu))).toContain('Device');
    } finally { useDevice.getState().setRamCap(was); }
  });

  it('the workers setting reaches every pool (a live binding); round 19: the driving search batch doesn\'t follow it', () => {
    const was = pool.POOL_SIZE;
    try {
      setPoolSize(12);
      expect(pool.POOL_SIZE).toBe(12);
      expect(searchBatch(3)).toBe(4);
      setPoolSize(8);
      expect(searchBatch(3)).toBe(4);
      // The store's setter saves it and sets the pool's size.
      useDevice.getState().setWorkers(2);
      expect(useDevice.getState().workers).toBe(2);
      expect(pool.POOL_SIZE).toBe(2);
      useDevice.getState().setWorkers(0);
      expect(pool.POOL_SIZE).toBe(autoWorkers());
    } finally {
      setPoolSize(was);
    }
  });

  it('the menu button shows the workers in use', () => {
    const html = renderToStaticMarkup(createElement(DeviceMenu));
    expect(html).toContain('Device');
    expect(html).toMatch(/\d+ workers/);
  });

  it('round 19: the search plan — its setters change the project (an unsaved change), the batch the search uses', () => {
    const l = useLoop.getState();
    const before = useApp.getState().vehicleOptimizer.loop;
    try {
      setSearchBatch(24);
      setRateBatch(4);
      expect(useLoop.getState()).toMatchObject({ searchBatch: 24, rateBatch: 4 });
      expect(useApp.getState().vehicleOptimizer.loop).toMatchObject({ searchBatch: 24, rateBatch: 4 });
      expect(searchBatch(1)).toBe(24);
      expect(searchBatch(5)).toBe(4);
      expect(SEARCH_BATCH_CHOICES).toContain(12);
      expect(RATE_BATCH_CHOICES).toContain(12);
    } finally {
      setSearchBatch(l.searchBatch);
      setRateBatch(l.rateBatch);
      if (before) useApp.getState().updateVehicleOptimizer((o) => ({ ...o, loop: before }));
    }
  });
});
