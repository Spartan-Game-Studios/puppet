import { describe, expect, it } from 'vitest';
import { appPrefs, clampScale, DEFAULT_A11Y, DEFAULT_DISPLAY, motionReduced, onAccent, parseAccent, pixelRatioFor, themeDark } from '../src/app/appSettings';

describe('app settings', () => {
  it('start from the defaults when the file has none', () => {
    const s: Record<string, unknown> = {};
    expect(appPrefs(s)).toEqual({ display: DEFAULT_DISPLAY, a11y: DEFAULT_A11Y });
    expect(s.display).toEqual({ theme: 'light', accent: '#ff3b00', uiScale: 1, render: 'sharp', fullscreen: false });
    expect(s.a11y).toEqual({ reduceMotion: 'system', highContrast: false, showKeys: true });
  });

  it('clean up a hand-edited file', () => {
    const s = { display: { theme: 'neon', accent: 'teal', uiScale: 3, render: 'ultra', fullscreen: 'yes' }, a11y: { reduceMotion: 'sometimes', showKeys: 0 } } as never;
    const { display, a11y } = appPrefs(s);
    expect(display).toEqual({ theme: 'light', accent: '#ff3b00', uiScale: 1.5, render: 'sharp', fullscreen: false });
    expect(a11y).toEqual({ reduceMotion: 'system', highContrast: false, showKeys: true });
  });

  it('snap the interface size to an offered step', () => {
    expect(clampScale(1.12)).toBe(1.1);
    expect(clampScale(0.5)).toBe(0.8);
    expect(clampScale('big')).toBe(1);
  });

  it('pick the 3D pixel ratio from the quality and the screen', () => {
    expect(pixelRatioFor('sharp', 3)).toBe(2);
    expect(pixelRatioFor('sharp', 1.5)).toBe(1.5);
    expect(pixelRatioFor('sharp', 0.5)).toBe(1);
    expect(pixelRatioFor('standard', 2)).toBe(1);
    expect(pixelRatioFor('fast', 2)).toBe(0.75);
  });

  it('reduce motion: on, off, or as the system says', () => {
    expect(motionReduced('on', false)).toBe(true);
    expect(motionReduced('off', true)).toBe(false);
    expect(motionReduced('system', true)).toBe(true);
    expect(motionReduced('system', false)).toBe(false);
  });

  it('dark theme: dark, or as the system says', () => {
    expect(themeDark('dark', false)).toBe(true);
    expect(themeDark('light', true)).toBe(false);
    expect(themeDark('system', true)).toBe(true);
    expect(themeDark('system', false)).toBe(false);
  });

  it('read any accent colour, and the names the old swatches saved', () => {
    expect(parseAccent('#00AAFF')).toBe('#00aaff');
    expect(parseAccent('0af')).toBe('#00aaff');
    expect(parseAccent('cyan')).toBe('#00c8f0');
    expect(parseAccent('#12345')).toBeNull();
    expect(parseAccent(42)).toBeNull();
    expect(appPrefs({ display: { accent: 'pink' } } as never).display.accent).toBe('#ff4fd8');
  });

  it('put black text on light accents and white on dark ones', () => {
    expect(onAccent('#ff3b00')).toBe('#0a0a0a');
    expect(onAccent('#ffd400')).toBe('#0a0a0a');
    expect(onAccent('#1a237e')).toBe('#ffffff');
    expect(onAccent('#000000')).toBe('#ffffff');
  });
});
