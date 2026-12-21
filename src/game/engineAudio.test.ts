import test from 'node:test';
import assert from 'node:assert/strict';
import { computeEnginePlaybackRate, lerpPlaybackRate } from './engineAudio';

test('computeEnginePlaybackRate maps idle to 0.85x and full speed to ~1.60x', () => {
  assert.equal(computeEnginePlaybackRate({ speedKmh: 0, throttlePressed: false }), 0.85);
  assert.ok(computeEnginePlaybackRate({ speedKmh: 0, throttlePressed: true }) > 0.9);
  const full = computeEnginePlaybackRate({ speedKmh: 160, throttlePressed: false });
  assert.ok(Math.abs(full - 1.6) < 1e-6);
  // Clamps cleanly beyond top speed
  const over = computeEnginePlaybackRate({ speedKmh: 300, throttlePressed: true });
  assert.ok(over <= 1.651);
});

test('lerpPlaybackRate smoothly approaches target without snapping', () => {
  const next = lerpPlaybackRate(0.85, 1.6, 1 / 60, 6.5);
  assert.ok(next > 0.85 && next < 1.0);
  assert.equal(lerpPlaybackRate(1.1, 1.6, 0), 1.1);
});
