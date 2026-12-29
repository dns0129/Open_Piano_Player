import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { trackViewport } from "../src/viewport.js";

function setup(t, visual = true) {
  const { window } = new JSDOM("");
  Object.assign(window, { innerWidth: 834, innerHeight: 1194 });
  if (visual)
    window.visualViewport = Object.assign(new window.EventTarget(), {
      width: 834,
      height: 1194,
      scale: 1,
    });
  const stop = trackViewport(window);
  t.after(() => {
    stop();
    window.close();
  });
  const change = (target, props, type = "resize") => {
    Object.assign(target, props);
    target.dispatchEvent(new window.Event(type));
  };
  return {
    window,
    visual: window.visualViewport,
    change,
    stop,
    height: () =>
      window.document.documentElement.style.getPropertyValue("--app-height"),
  };
}

test("iPad rotation uses window dimensions even when WebKit still reports the old visual viewport", (t) => {
  const { window, visual, change, height } = setup(t);
  assert.equal(height(), "1194px");
  change(window, { innerWidth: 1194, innerHeight: 834 });
  assert.equal(height(), "834px");
  change(visual, { width: 1194, height: 834 });
  change(window, { innerWidth: 834, innerHeight: 1194 });
  assert.equal(height(), "1194px");
  change(visual, { width: 834, height: 1194 });
  assert.equal(height(), "1194px");
});

test("an onscreen keyboard can reduce available height, pinch zoom cannot resize the app", (t) => {
  const { window, visual, change, height } = setup(t);
  change(visual, { height: 790.5 });
  assert.equal(height(), "790.5px");
  change(visual, { height: 395.25, width: 417, scale: 2 });
  change(window, {});
  assert.equal(height(), "790.5px");
  change(visual, { height: 1194, width: 834, scale: 1 });
  assert.equal(height(), "1194px");
  change(visual, { height: 0 });
  assert.equal(height(), "1194px");
});

test("restore cached page without a visualViewport and detach resize listeners", (t) => {
  const { window, change, stop, height } = setup(t, false);
  change(window, { innerHeight: 744 }, "pageshow");
  assert.equal(height(), "744px");
  stop();
  change(window, { innerHeight: 834 });
  assert.equal(height(), "");
});
