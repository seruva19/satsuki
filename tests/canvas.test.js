import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import {
  createSatsukiAmbientCanvas,
  SATSUKI_PALETTES,
  createSatsuki,
} from '../src/index.js';

test('SATSUKI_PALETTES provides meadow, dawn, and twilight pigment configs', () => {
  assert.ok(SATSUKI_PALETTES.meadow, 'meadow palette should be defined');
  assert.ok(SATSUKI_PALETTES.dawn, 'dawn palette should be defined');
  assert.ok(SATSUKI_PALETTES.twilight, 'twilight palette should be defined');

  assert.equal(SATSUKI_PALETTES.meadow.bg, '#FAF7F2');
  assert.equal(SATSUKI_PALETTES.dawn.bg, '#FAF3EC');
  assert.equal(SATSUKI_PALETTES.twilight.bg, '#0B1120');

  assert.ok(Array.isArray(SATSUKI_PALETTES.meadow.pigments));
  assert.ok(SATSUKI_PALETTES.meadow.pigments.length >= 3);
});

test('createSatsukiAmbientCanvas gracefully handles SSR and mock DOM environments', () => {
  // 1. SSR test
  const ssrInstance = createSatsukiAmbientCanvas(null);
  assert.equal(ssrInstance.canvas, null);
  assert.doesNotThrow(() => ssrInstance.setPalette('dawn'));
  assert.doesNotThrow(() => ssrInstance.pause());
  assert.doesNotThrow(() => ssrInstance.resume());
  assert.doesNotThrow(() => ssrInstance.destroy());

  // 2. DOM test
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>');
  const target = dom.window.document.getElementById('app');

  const instance = createSatsuki({
    target,
    theme: 'minimal',
    palette: 'dawn',
  });

  assert.equal(target.getAttribute('data-satsuki-palette'), 'dawn');
  assert.equal(target.getAttribute('data-satsuki-theme'), 'minimal');
  assert.equal(target.classList.contains('satsuki-theme-minimal'), true);

  instance.destroy();
  assert.equal(target.hasAttribute('data-satsuki-palette'), false);
  assert.equal(target.hasAttribute('data-satsuki-theme'), false);
});
