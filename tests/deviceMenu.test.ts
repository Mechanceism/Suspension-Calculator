import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { autoWorkers, workersFor, setPoolSize } from '../src/app/workerPool';
import * as pool from '../src/app/workerPool';
import { useDevice } from '../src/app/device';
import { searchBatch } from '../src/app/testOptimize';
import { DeviceMenu } from '../src/app/panels/DeviceMenu';

describe('round 14, P1: the Device menu', () => {
  it('Auto: half the threads, at least 8, one left for the page', () => {
    expect(autoWorkers(24)).toBe(12);
    expect(autoWorkers(32)).toBe(16);
    expect(autoWorkers(16)).toBe(8);
    expect(autoWorkers(8)).toBe(7);
    expect(autoWorkers(4)).toBe(3);
    expect(autoWorkers(2)).toBe(1);
    expect(autoWorkers(1)).toBe(1);
    // A number asked for: at most the threads.
    expect(workersFor(0, 24)).toBe(12);
    expect(workersFor(20, 24)).toBe(20);
    expect(workersFor(40, 24)).toBe(24);
  });

  it('the workers setting reaches every pool (a live binding), the driving search batch with it', () => {
    const was = pool.POOL_SIZE;
    try {
      setPoolSize(12);
      expect(pool.POOL_SIZE).toBe(12);
      expect(searchBatch(3)).toBe(4);
      setPoolSize(8);
      expect(searchBatch(3)).toBe(2);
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
});
