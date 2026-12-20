import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyLyricLeap,
  classifyTimeJump,
  computeSnapshotDimensions,
  easeLyricJump,
  getMvTransitionTiming,
} from './motionTransitions';

describe('motionTransitions pure helpers', () => {
  it('classifies small scrubs (< 4s) as non-jump and large jumps (2s -> 120s) as forward jump', () => {
    const tiny = classifyTimeJump(2, 4.5, true);
    assert.equal(tiny.isSignificantJump, false);
    assert.equal(tiny.direction, 'none');

    const bigFwd = classifyTimeJump(2, 120, true);
    assert.equal(bigFwd.isSignificantJump, true);
    assert.equal(bigFwd.direction, 'forward');
    assert.equal(bigFwd.absDeltaSec, 118);
    assert.ok(bigFwd.intensity >= 0.9);

    const bigBwd = classifyTimeJump(135, 12, true);
    assert.equal(bigBwd.isSignificantJump, true);
    assert.equal(bigBwd.direction, 'backward');
    assert.equal(bigBwd.absDeltaSec, 123);

    const nonExplicit = classifyTimeJump(2, 120, false);
    assert.equal(nonExplicit.isSignificantJump, false);
  });

  it('distinguishes single-line progression from multi-line lyric leaps', () => {
    assert.deepEqual(classifyLyricLeap(-1, 0), {
      isBigLeap: false,
      direction: 'forward',
      lineDelta: 0,
    });
    assert.deepEqual(classifyLyricLeap(-1, 6), {
      isBigLeap: true,
      direction: 'forward',
      lineDelta: 6,
    });
    assert.deepEqual(classifyLyricLeap(3, 4), {
      isBigLeap: false,
      direction: 'forward',
      lineDelta: 1,
    });
    assert.deepEqual(classifyLyricLeap(2, 24), {
      isBigLeap: true,
      direction: 'forward',
      lineDelta: 22,
    });
    assert.deepEqual(classifyLyricLeap(20, 5), {
      isBigLeap: true,
      direction: 'backward',
      lineDelta: 15,
    });
  });

  it('caps snapshot dimensions while preserving aspect ratio', () => {
    assert.deepEqual(computeSnapshotDimensions(3840, 2160, 1080), {
      width: 1080,
      height: 608,
    });
    assert.deepEqual(computeSnapshotDimensions(720, 480, 1080), {
      width: 720,
      height: 480,
    });
  });

  it('returns distinct GPU-safe MV transition profiles for skip, seek, and switch', () => {
    const sw = getMvTransitionTiming('switch');
    const sk = getMvTransitionTiming('seek');
    const sm = getMvTransitionTiming('skip-mid');
    assert.ok(sw.dissolveMs > sk.dissolveMs);
    assert.ok(sm.maxHoldMs >= sm.dissolveMs);
    assert.ok(sw.veilBackground.includes('radial-gradient'));
  });

  it('evaluates easeLyricJump cleanly at endpoints 0 and 1', () => {
    assert.equal(easeLyricJump(0, false), 0);
    assert.equal(easeLyricJump(1, false), 1);
    assert.equal(easeLyricJump(0, true), 0);
    assert.equal(easeLyricJump(1, true), 1);
    // Big leap settles smoothly slightly past 1 mid-flight before returning to 1
    assert.ok(easeLyricJump(0.75, true) > 1);
  });
});
