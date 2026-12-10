/**
 * ピーク探しの設定の保存（この端末の中だけ）と、変わったことの知らせ。
 */
import { useSyncExternalStore } from 'react';
import { scopedKey } from '../store/profile';
import { DEFAULT_PEAK_SETTINGS, sanitizeSettings, type PeakSettings } from './model';

const KEY = scopedKey('vivid.peakSettings');

function read(): PeakSettings {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? sanitizeSettings(JSON.parse(raw)) : DEFAULT_PEAK_SETTINGS;
  } catch {
    return DEFAULT_PEAK_SETTINGS;
  }
}

let settings: PeakSettings = read();
const listeners = new Set<() => void>();

export const peakStore = {
  get: () => settings,
  set: (patch: Partial<PeakSettings>) => {
    settings = sanitizeSettings({ ...settings, ...patch });
    try {
      localStorage.setItem(KEY, JSON.stringify(settings));
    } catch {
      /* 覚えられなくても、この回は効く */
    }
    listeners.forEach((fn) => fn());
  },
  reset: () => peakStore.set({ ...DEFAULT_PEAK_SETTINGS, weights: {} }),
  subscribe: (fn: () => void) => {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },
};

export function usePeakSettings(): PeakSettings {
  return useSyncExternalStore(peakStore.subscribe, peakStore.get, peakStore.get);
}
