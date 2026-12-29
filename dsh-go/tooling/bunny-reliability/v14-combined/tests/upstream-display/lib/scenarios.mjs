import { DisplayWorld } from './display-world.mjs';

const win = (name, startMs, endMs) => ({ name, startMs, endMs });

function pauseInactive(world, atMs) {
  world.at(atMs, () => {
    world.activity.onPause();
    world.setLifecycle('inactive');
  });
}

function resumeFromInactive(world, atMs) {
  world.at(atMs, () => {
    // MainActivity.onResume calls super.onResume() first (engine lifecycle), then framesActive/apply.
    world.setLifecycle('resumed');
    world.activity.onResume();
  });
}

function pauseFullBackground(world, pauseMs, stopMs) {
  world.at(pauseMs, () => {
    world.activity.onPause();
    world.setLifecycle('inactive');
  });
  world.at(stopMs, () => world.setLifecycle('paused'));
}

function resumeFromFullBackground(world, atMs) {
  world.at(atMs, () => {
    // super.onResume -> engine resumed (paused->resumed enables frames + schedules one frame);
    // then MainActivity sets framesActive=true and applies.
    world.setLifecycle('resumed');
    world.activity.onResume();
  });
}

function jittered(world, ms, fn, rangeUs = 2000) {
  world.scheduleAt(ms * 1000 + world.jitter(rangeUs), fn);
}

function keys(world, fromMs, toMs, stepMs = 100) {
  for (let t = fromMs; t <= toMs; t += stepMs) {
    jittered(world, t, () => world.requestFrame('key', true), 1000);
  }
}

export const SCENARIOS = {
  'static-reading': {
    description: 'Cold start startup frames then 10s completely static reading (no focus, no thinking).',
    horizonMs: 12000,
    windows: [win('idle', 2000, 12000)],
    schedule(world) {
      world.coldStart();
    },
  },
  'scroll-fling': {
    description: 'Static, then continuous 120Hz scroll/fling frames for 2s, then stop.',
    horizonMs: 10000,
    windows: [win('scroll', 2000, 4000), win('afterScrollRelease', 4700, 10000)],
    schedule(world) {
      world.coldStart();
      world.startContinuousFrames(2000, 4000, 'scroll', true);
    },
  },
  'fast-gestures': {
    description: 'Three scroll bursts 300ms apart (merged) then a separate burst after 1.1s gap.',
    horizonMs: 12000,
    windows: [win('merged', 2000, 4500), win('gap', 4500, 6000), win('separate', 6000, 7200), win('after', 7500, 12000)],
    schedule(world) {
      world.coldStart();
      for (const [a, b] of [[2000, 2400], [2700, 3100], [3400, 3800], [6000, 6500]]) {
        world.startContinuousFrames(a, b, 'scroll', true);
      }
    },
  },
  'typing-focused': {
    description: 'Focus composer, type for 2s, keep focus; cursor blinks every 500ms (Flutter EditableText).',
    horizonMs: 15000,
    windows: [win('typing', 2000, 4000), win('afterKeysFocused', 5000, 15000)],
    schedule(world) {
      world.coldStart();
      jittered(world, 2000, () => world.requestFrame('tap', true), 1000);
      world.startCursorBlink(2000);
      keys(world, 2000, 3900, 100);
    },
  },
  'cursor-focused-static': {
    description: 'Tap composer to focus, no typing, cursor blinks every 500ms for 12.5s.',
    horizonMs: 15000,
    windows: [win('afterTapSettle', 3000, 15000)],
    schedule(world) {
      world.coldStart();
      jittered(world, 2000, () => world.requestFrame('tap', true), 1000);
      world.startCursorBlink(2000);
    },
  },
  'typing-then-unfocus': {
    description: 'Type for 2s, focus stays with cursor blink until unfocus at 6s.',
    horizonMs: 10000,
    windows: [win('focusedIdle', 4000, 6000), win('afterUnfocus', 7000, 10000)],
    schedule(world) {
      world.coldStart();
      jittered(world, 2000, () => world.requestFrame('tap', true), 1000);
      world.startCursorBlink(2000);
      keys(world, 2000, 3900, 100);
      jittered(world, 6000, () => {
        if (world.cursorBlinkTimer) {
          world.cursorBlinkTimer.cancel();
          world.cursorBlinkTimer = null;
        }
        world.requestFrame('unfocus', true);
      }, 500);
    },
  },
  'static-thinking': {
    description: 'Thinking dots visible and animating for 40s (1200ms controller + 1320ms periodic timer), then removed.',
    horizonMs: 60000,
    windows: [win('thinking', 2000, 42000), win('thinkingAfterSend', 3000, 42000), win('after', 42700, 60000)],
    schedule(world) {
      world.coldStart();
      world.mountThinking(2000, { mountFrameActivity: true });
      world.unmountThinking(42000);
    },
  },
  'streaming-thinking': {
    description: 'Thinking dots animate; streaming draft frames every 280ms for 18s; static thinking continues to 26.2s.',
    horizonMs: 30000,
    windows: [win('stream', 2500, 20250), win('afterStreamWhileThinking', 21000, 26200), win('after', 26900, 30000)],
    schedule(world) {
      world.coldStart();
      world.mountThinking(2000, { mountFrameActivity: true });
      world.pulseFramesFromTo(2500, 20250, 280, 'stream', true);
      world.unmountThinking(26200);
    },
  },
  'streaming-thinking-anim-off': {
    description: 'Animations disabled: thinking dots do not tick; streaming draft frames every 280ms for 18s.',
    horizonMs: 30000,
    windows: [win('stream', 2500, 20250), win('afterStreamWhileThinking', 21000, 26200), win('after', 26900, 30000)],
    schedule(world) {
      world.coldStart();
      world.mountThinking(2000, { enabled: false, mountFrameActivity: true });
      world.pulseFramesFromTo(2500, 20250, 280, 'stream', true);
      world.unmountThinking(26200);
    },
  },
  'thinking-out-of-view': {
    description: 'Thinking runs 2-15s; scrolled out of viewport at 5s (cached row), back in view at 12s.',
    horizonMs: 20000,
    windows: [win('visible1', 2000, 5000), win('outOfView', 5700, 12000), win('visible2', 12000, 15000), win('after', 15700, 20000)],
    schedule(world) {
      world.coldStart();
      world.mountThinking(2000);
      world.thinkingScrollOut(5000);
      world.thinkingScrollIn(12000);
      world.unmountThinking(15000);
    },
  },
  'animations-off': {
    description: 'Animations disabled before thinking mounts; thinking exists 2-8s without ticker frames.',
    horizonMs: 12000,
    windows: [win('thinking', 2000, 8000), win('quiet', 3000, 7900), win('afterSend', 3000, 12000)],
    schedule(world) {
      world.coldStart();
      world.mountThinking(2000, { enabled: false });
      world.unmountThinking(8000);
    },
  },
  'animations-off-mid-thinking': {
    description: 'Thinking animates from 2s; animations turned off at 5s; thinking removed at 8s.',
    horizonMs: 12000,
    windows: [win('beforeOff', 2000, 5000), win('afterOffQuiet', 6000, 7900), win('afterOff', 5700, 12000)],
    schedule(world) {
      world.coldStart();
      world.mountThinking(2000);
      world.thinkingSetAnimations(5000, false);
      world.unmountThinking(8000);
    },
  },
  'scroll-while-thinking': {
    description: 'Thinking animates; user scrolls 4-5s; thinking removed at 8s.',
    horizonMs: 10000,
    windows: [win('thinkingPreScroll', 2500, 4000), win('scroll', 4000, 5000), win('afterScroll', 5700, 8000)],
    schedule(world) {
      world.coldStart();
      world.mountThinking(2000);
      world.startContinuousFrames(4000, 5000, 'scroll', true);
      world.unmountThinking(8000);
    },
  },
  'resume-inactive-static': {
    description: 'Settled static page; onPause only (inactive, framesEnabled stays true) 5s; onResume with no new frame.',
    horizonMs: 30000,
    windows: [win('beforePause', 2000, 5000), win('paused', 5000, 10000), win('afterResume', 10000, 30000)],
    schedule(world) {
      world.coldStart();
      pauseInactive(world, 5000);
      resumeFromInactive(world, 10000);
    },
  },
  'resume-inactive-with-frame': {
    description: 'Same inactive-only pause/resume, then one user frame arrives 5ms after resume.',
    horizonMs: 15000,
    windows: [win('afterResumeFrame', 10000, 15000), win('afterRelease', 11000, 15000)],
    schedule(world) {
      world.coldStart();
      pauseInactive(world, 5000);
      resumeFromInactive(world, 10000);
      jittered(world, 10005, () => world.requestFrame('tap', true), 500);
    },
  },
  'resume-background-full': {
    description: 'Settled static page; onPause+onStop (paused, framesEnabled=false) 5s; onResume (Flutter schedules one frame).',
    horizonMs: 15000,
    windows: [win('afterResume', 10000, 15000), win('afterRelease', 11000, 15000)],
    schedule(world) {
      world.coldStart();
      pauseFullBackground(world, 5000, 5100);
      resumeFromFullBackground(world, 10000);
    },
  },
  'mode-switch-max-auto-no-frame': {
    description: 'Tap frame at 3s (active+framesActive true), set max at 3.2s, switch back to auto at 6s with no frame.',
    horizonMs: 25000,
    windows: [win('max', 3200, 6000), win('afterAuto', 6000, 25000)],
    schedule(world) {
      world.coldStart();
      jittered(world, 3000, () => world.requestFrame('tap', true), 500);
      jittered(world, 3200, () => world.service.setMode('max'), 500);
      jittered(world, 6000, () => world.service.setMode('auto'), 500);
    },
  },
  'mode-switch-with-frame': {
    description: 'Same sequence, but one UI frame follows the auto switch at 6.005s.',
    horizonMs: 25000,
    windows: [win('afterAuto', 6000, 25000), win('afterRelease', 7000, 25000)],
    schedule(world) {
      world.coldStart();
      jittered(world, 3000, () => world.requestFrame('tap', true), 500);
      jittered(world, 3200, () => world.service.setMode('max'), 500);
      jittered(world, 6000, () => world.service.setMode('auto'), 500);
      jittered(world, 6005, () => world.requestFrame('tap', true), 500);
    },
  },
  'mode-same-no-dup': {
    description: 'setMode(auto) called 10 times after start; no duplicate channel calls expected.',
    horizonMs: 5000,
    windows: [],
    schedule(world) {
      world.coldStart();
      for (let i = 0; i < 10; i++) jittered(world, 2000 + i, () => world.service.setMode('auto'), 0);
    },
  },
  'max-mode': {
    description: 'Set max at 2s; app goes full background 5-8s; dots/static otherwise.',
    horizonMs: 12000,
    windows: [win('foregroundMax', 2000, 5000), win('background', 5000, 8000), win('afterResume', 8000, 12000)],
    schedule(world) {
      world.coldStart();
      jittered(world, 2000, () => world.service.setMode('max'), 500);
      pauseFullBackground(world, 5000, 5100);
      resumeFromFullBackground(world, 8000);
    },
  },
  'system-mode': {
    description: 'Set system at 2s, then 1s of scroll frames 3-4s; must never declare a preference.',
    horizonMs: 8000,
    windows: [win('afterSystem', 2000, 8000)],
    schedule(world) {
      world.coldStart();
      jittered(world, 2000, () => world.service.setMode('system'), 500);
      world.startContinuousFrames(3000, 4000, 'scroll', true);
    },
  },
};

export function executeScenario(id, { facts, variant = 'source', jitterUs = 0, seed = 1, idleOverrideMs = null } = {}) {
  const sc = SCENARIOS[id];
  if (!sc) throw new Error('unknown scenario ' + id);
  const world = new DisplayWorld({ facts, variant, jitterUs, seed, idleOverrideMs });
  const t0 = process.hrtime.bigint();
  sc.schedule(world);
  world.runUntil(sc.horizonMs * 1000);
  const wallMs = Number(process.hrtime.bigint() - t0) / 1e6;
  const summary = world.summary(sc.horizonMs);
  const windows = {};
  for (const w of sc.windows || []) {
    windows[w.name] = {
      startMs: w.startMs,
      endMs: w.endMs,
      highRefreshMs: world.highRefreshBetween(w.startMs * 1000, w.endMs * 1000),
      frames: world.countFramesBetween(w.startMs * 1000, w.endMs * 1000),
    };
  }
  const lastFrame = world.frames.length ? world.frames[world.frames.length - 1] : null;
  let lastActivityFrame = null;
  for (let i = world.frames.length - 1; i >= 0; i--) {
    if (world.frames[i].activity) {
      lastActivityFrame = world.frames[i];
      break;
    }
  }
  const lastFrameMs = lastFrame ? lastFrame.tUs / 1000 : null;
  const lastActivityFrameMs = lastActivityFrame ? lastActivityFrame.tUs / 1000 : null;
  const tailHighAfterLastFrameMs =
    lastFrame == null ? 0 : world.highRefreshBetween(lastFrame.tUs, sc.horizonMs * 1000);
  return {
    scenario: id,
    description: sc.description,
    horizonMs: sc.horizonMs,
    variant,
    config: summary.config,
    windows,
    lastFrameMs,
    lastActivityFrameMs,
    tailHighAfterLastFrameMs,
    wallMs: Number(wallMs.toFixed(3)),
    summary,
  };
}
