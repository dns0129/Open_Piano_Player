import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import {
  mountPracticeLayout,
  practicePresentation,
  practiceLayout,
} from "../src/practice-layout.js";

function setup(width = 1194, height = 834, storage) {
  const dom = new JSDOM(
    `<div class="app-shell has-practice"><header class="app-header"></header><main><div class="practice-layout-bar">${["topbar", "sidebar", "keyboard", "focus"].map((panel) => `<button data-layout="${panel}">${panel}</button>`).join("")}</div><aside id="practice-sidebar"><button data-layout-close>Close</button><input value="96"></aside><section class="score-stage"><div id="notation">score</div></section><section class="playback-dock"><button id="play">Pause</button><input id="seek" value="48"></section></main><nav class="mobile-nav"></nav></div>`,
    { url: "https://qinban.test", pretendToBeVisual: true },
  );
  const { window } = dom;
  window.HTMLElement.prototype.getClientRects = () => [{}];
  window.requestAnimationFrame = (callback) => {
    callback();
    return 1;
  };
  window.cancelAnimationFrame = () => {};
  const shell = window.document.querySelector(".app-shell");
  const resize = (w, h) => {
    window.innerWidth = w;
    window.innerHeight = h;
    window.dispatchEvent(new window.Event("resize"));
  };
  resize(width, height);
  let dispose = mountPracticeLayout(shell, { storage, viewport: window });
  return {
    window,
    shell,
    resize,
    click: (panel) => shell.querySelector(`[data-layout="${panel}"]`).click(),
    remount: () => {
      dispose();
      dispose = mountPracticeLayout(shell, { storage, viewport: window });
    },
    close: () => {
      dispose();
      dom.window.close();
    },
  };
}

test("iPad portrait and iPhone landscape use the whole score; phones have no default side panel or keyboard", () => {
  assert.equal(practicePresentation(834, 1194), "portrait");
  assert.equal(practiceLayout("portrait").focus, false);
  assert.equal(practiceLayout("portrait").sidebar, false);
  assert.equal(practiceLayout(practicePresentation(1194, 834)).focus, false);
  assert.equal(practicePresentation(390, 844), "phone");
  assert.equal(practicePresentation(844, 390), "phone-landscape");
  assert.equal(practiceLayout(practicePresentation(844, 390)).focus, true);
  assert.equal(practiceLayout("phone").keyboard, false);
});

test("desktop starts with the keyboard folded and honors a saved choice", () => {
  assert.equal(practiceLayout("desktop").keyboard, false);
  assert.equal(practiceLayout("desktop").sidebar, true);
  assert.equal(
    practiceLayout("desktop", { desktop: { keyboard: true } }).keyboard,
    true,
  );
});

test("iPad landscape starts with the keyboard folded and remembers an explicit choice", () => {
  for (const [width, height] of [
    [1024, 768],
    [1194, 834],
    [1366, 1024],
  ]) {
    const t = setup(width, height);
    try {
      assert.ok(t.shell.classList.contains("keyboard-hidden"));
      assert.equal(
        t.shell
          .querySelector('[data-layout="keyboard"]')
          .getAttribute("aria-expanded"),
        "false",
      );
      t.click("keyboard");
      assert.ok(!t.shell.classList.contains("keyboard-hidden"));
      t.remount();
      assert.ok(!t.shell.classList.contains("keyboard-hidden"));
      t.resize(height, width);
      assert.ok(t.shell.classList.contains("keyboard-hidden"));
      t.resize(width, height);
      assert.ok(!t.shell.classList.contains("keyboard-hidden"));
      t.click("keyboard");
      t.remount();
      assert.ok(t.shell.classList.contains("keyboard-hidden"));
    } finally {
      t.close();
    }
  }
});

test("folding panels and rotating keep the same player, score DOM and current beat", () => {
  const t = setup();
  try {
    const score = t.shell.querySelector("#notation"),
      play = t.shell.querySelector("#play"),
      seek = t.shell.querySelector("#seek");
    let played = 0;
    play.onclick = () => played++;
    t.click("keyboard");
    t.click("topbar");
    t.click("sidebar");
    t.click("keyboard");
    for (const panel of ["topbar", "sidebar", "keyboard"])
      assert.ok(t.shell.classList.contains(`${panel}-hidden`));
    t.resize(834, 1194);
    assert.ok(t.shell.classList.contains("sidebar-hidden"));
    assert.ok(!t.shell.classList.contains("topbar-hidden"));
    play.click();
    assert.equal(played, 1);
    assert.equal(seek.value, "48");
    assert.equal(t.shell.querySelector("#notation"), score);
    t.resize(1194, 834);
    assert.ok(!t.shell.classList.contains("is-focus"));
    for (const panel of ["topbar", "sidebar", "keyboard"])
      assert.ok(
        t.shell.classList.contains(`${panel}-hidden`),
        "landscape choices are retained",
      );
    t.remount();
    assert.ok(
      t.shell.classList.contains("keyboard-hidden"),
      "a full app render restores layout preferences",
    );
  } finally {
    t.close();
  }
});

test("entering and leaving portrait focus is reversible and does not change the landscape layout", () => {
  const t = setup(834, 1194);
  try {
    assert.ok(!t.shell.classList.contains("topbar-hidden"));
    t.click("focus");
    assert.ok(t.shell.classList.contains("is-focus"));
    assert.ok(t.shell.classList.contains("topbar-hidden"));
    assert.ok(t.shell.querySelector(".app-header").inert);
    t.click("focus");
    assert.ok(!t.shell.classList.contains("is-focus"));
    assert.ok(!t.shell.classList.contains("topbar-hidden"));
    t.click("keyboard");
    t.resize(1194, 834);
    assert.ok(t.shell.classList.contains("keyboard-hidden"));
    t.click("keyboard");
    t.resize(834, 1194);
    assert.ok(!t.shell.classList.contains("is-focus"));
    assert.ok(!t.shell.classList.contains("keyboard-hidden"));
    t.remount();
    assert.ok(!t.shell.classList.contains("is-focus"));
  } finally {
    t.close();
  }
});

test("phone settings drawer traps keyboard focus and restores accessible background on Escape", () => {
  const t = setup(390, 844);
  try {
    const side = t.shell.querySelector("#practice-sidebar");
    t.click("sidebar");
    assert.equal(side.getAttribute("role"), "dialog");
    assert.equal(side.getAttribute("aria-modal"), "true");
    assert.equal(t.shell.querySelector(".score-stage").inert, true);
    const first = side.querySelector("button"),
      last = side.querySelector("input");
    last.focus();
    t.window.document.dispatchEvent(
      new t.window.KeyboardEvent("keydown", { key: "Tab", cancelable: true }),
    );
    assert.equal(t.window.document.activeElement, first);
    t.window.document.dispatchEvent(
      new t.window.KeyboardEvent("keydown", { key: "Escape" }),
    );
    assert.ok(t.shell.classList.contains("sidebar-hidden"));
    assert.equal(side.hasAttribute("aria-modal"), false);
    assert.equal(t.shell.querySelector(".score-stage").inert, false);
  } finally {
    t.close();
  }
});

test("corrupt preferences and unavailable storage do not prevent reading a score", () => {
  for (const raw of [
    "null",
    "[]",
    '"invalid"',
    '{"portrait":{"focus":"false"}}',
  ]) {
    const t = setup(834, 1194, {
      getItem: () => raw,
      setItem: () => {
        throw Error("quota");
      },
    });
    try {
      assert.ok(!t.shell.classList.contains("is-focus"));
      t.click("focus");
      assert.ok(t.shell.classList.contains("is-focus"));
      t.click("topbar");
      assert.ok(!t.shell.classList.contains("is-focus"));
      assert.ok(!t.shell.classList.contains("topbar-hidden"));
    } finally {
      t.close();
    }
  }
});
test("a compact iPad panel overlays the paper without saving a modal state or changing the pinned landscape panel", () => {
  for (const [width, height] of [
    [744, 1133],
    [834, 1194],
    [744, 580],
    [959, 600],
  ]) {
    const t = setup(width, height);
    try {
      const side = t.shell.querySelector("#practice-sidebar");
      const bar = t.shell.querySelector(".practice-layout-bar");
      const trigger = bar.querySelector('[data-layout="sidebar"]');
      const dock = t.shell.querySelector(".playback-dock");
      assert.ok(t.shell.classList.contains("settings-overlay"));
      assert.ok(t.shell.classList.contains("sidebar-hidden"));
      trigger.focus();
      t.click("sidebar");
      assert.equal(side.getAttribute("role"), "dialog");
      assert.equal(
        t.window.document.activeElement,
        side.querySelector("button"),
      );
      assert.ok(bar.inert && dock.inert);
      t.window.document.dispatchEvent(
        new t.window.KeyboardEvent("keydown", { key: "Escape" }),
      );
      assert.equal(t.window.document.activeElement, trigger);
      assert.ok(!bar.inert && !dock.inert);
      t.click("sidebar");
      t.remount();
      assert.ok(t.shell.classList.contains("sidebar-hidden"));
      t.click("sidebar");
      t.resize(1194, 834);
      assert.equal(side.getAttribute("role"), "complementary");
      assert.equal(side.hasAttribute("aria-modal"), false);
      assert.ok(!dock.inert && !bar.inert && !side.inert);
      t.click("sidebar");
      t.resize(width, height);
      assert.ok(t.shell.classList.contains("sidebar-hidden"));
      t.click("sidebar");
      t.resize(1194, 834);
      assert.ok(!dock.inert && !bar.inert && side.inert);
      assert.equal(t.window.document.activeElement, trigger);
    } finally {
      t.close();
    }
  }
});
