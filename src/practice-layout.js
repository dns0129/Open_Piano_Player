// Keep layout changes separate from score/player rendering: rotating or folding a
// panel must never replace a playing score, restart audio, or lose its position.
const STORAGE_KEY = "qinban-practice-layout-v1";
const panels = ["topbar", "sidebar", "keyboard", "focus"];

export function practicePresentation(width, height) {
  if (width < 700 || (height < 500 && width < 1000))
    return width > height ? "phone-landscape" : "phone";
  if (height > width && width <= 1400) return "portrait";
  return width <= 1400 ? "tablet" : "desktop";
}

export function practiceLayout(presentation, preferences = {}) {
  const roomy = presentation === "tablet" || presentation === "desktop";
  const layout = {
    topbar: true,
    sidebar: roomy,
    keyboard: false,
    // Portrait already gives the paper its full width. Keep navigation on
    // first open and reserve Focus for an intentional distraction-free view.
    focus: presentation === "phone-landscape",
  };
  for (const panel of panels) {
    const value = preferences?.[presentation]?.[panel];
    if (typeof value === "boolean") layout[panel] = value;
  }
  return layout;
}

export function mountPracticeLayout(
  shell,
  { storage, viewport = window, onPanelChange } = {},
) {
  let preferences;
  try {
    storage ??= viewport.localStorage;
    preferences = JSON.parse(storage.getItem(STORAGE_KEY)) || {};
  } catch {
    preferences = {};
  }
  if (typeof preferences !== "object" || Array.isArray(preferences))
    preferences = {};
  let presentation, layout, frame;
  const doc = shell.ownerDocument;
  const sidebar = shell.querySelector("#practice-sidebar");
  const bar = shell.querySelector(".practice-layout-bar");
  const header = shell.querySelector(".app-header");
  const keyboard = shell.querySelector("#practice-keyboard");
  const mobileNav = shell.querySelector(".mobile-nav");
  const score = shell.querySelector(".score-stage");
  const dock = shell.querySelector(".playback-dock");
  let drawerWasOpen = false,
    overlay = false,
    requestedDrawer = false,
    returnFocus;

  function apply() {
    presentation = practicePresentation(
      viewport.innerWidth,
      viewport.innerHeight,
    );
    layout = practiceLayout(presentation, preferences);
    // An open floating panel is transient, unlike a pinned landscape sidebar.
    // Don't cover the paper on rotation, app reopen or Split View entry.
    overlay = viewport.innerWidth < 960 || presentation.startsWith("phone");
    if (!overlay) requestedDrawer = false;
    const drawerOpen = overlay && requestedDrawer;
    const tablet = presentation === "tablet" || presentation === "portrait";
    const visible = {
      topbar: layout.topbar && !(tablet && layout.focus),
      sidebar: overlay ? drawerOpen : layout.sidebar && !layout.focus,
      keyboard: layout.keyboard && !layout.focus,
    };
    const active = doc.activeElement;
    shell.dataset.presentation = presentation;
    shell.classList.toggle("settings-overlay", overlay);
    shell.classList.toggle("is-focus", layout.focus);
    for (const [panel, shown] of Object.entries(visible)) {
      shell.classList.toggle(`${panel}-hidden`, !shown);
    }
    shell.querySelectorAll("[data-layout]").forEach((button) => {
      const panel = button.dataset.layout;
      if (panel === "focus")
        button.setAttribute("aria-pressed", String(layout.focus));
      else button.setAttribute("aria-expanded", String(visible[panel]));
    });
    sidebar.setAttribute("role", drawerOpen ? "dialog" : "complementary");
    if (drawerOpen) sidebar.setAttribute("aria-modal", "true");
    else sidebar.removeAttribute("aria-modal");
    for (const [element, inert, panel] of [
      [bar, drawerOpen],
      [score, drawerOpen],
      [dock, drawerOpen],
      [sidebar, !visible.sidebar, "sidebar"],
      [header, drawerOpen || !visible.topbar, "topbar"],
      [keyboard, drawerOpen || !visible.keyboard, "keyboard"],
      [mobileNav, drawerOpen || layout.focus, "focus"],
    ]) {
      if (!element) continue;
      element.inert = inert;
      if (!drawerOpen && inert && panel && element.contains(active))
        bar?.querySelector(`[data-layout="${panel}"]`)?.focus();
    }
    if (drawerOpen && !drawerWasOpen) {
      returnFocus = active;
      sidebar.querySelector("[data-layout-close]").focus();
    } else if (!drawerOpen && drawerWasOpen && !visible.sidebar) {
      const trigger = bar?.querySelector('[data-layout="sidebar"]');
      if (
        returnFocus?.isConnected &&
        returnFocus !== doc.body &&
        !returnFocus.closest("[inert]") &&
        returnFocus.getClientRects().length
      )
        returnFocus.focus();
      else trigger?.focus();
    }
    drawerWasOpen = drawerOpen;
  }
  function change(panels) {
    preferences[presentation] = {
      ...preferences[presentation],
      ...panels,
    };
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(preferences));
    } catch {
      /* Layout works in private/limited storage too. */
    }
    apply();
    // With reduced motion the paper changes height in this same event.
    // Keep it anchored even before the first ResizeObserver notification.
    onPanelChange?.();
  }
  function setSidebar(open) {
    if (overlay) {
      requestedDrawer = open;
      apply();
    } else change(open ? { sidebar: true, focus: false } : { sidebar: false });
  }
  const onClick = (event) => {
    const button = event.target.closest("[data-layout], [data-layout-close]");
    if (!button || !shell.contains(button)) return;
    if (button.hasAttribute("data-layout-close")) setSidebar(false);
    else {
      const panel = button.dataset.layout;
      if (panel === "sidebar")
        setSidebar(button.getAttribute("aria-expanded") !== "true");
      else if (panel === "focus") change({ focus: !layout.focus });
      else if (panel === "topbar")
        change(
          layout.focus && shell.classList.contains("topbar-hidden")
            ? { topbar: true, focus: false }
            : { topbar: !layout.topbar },
        );
      else change({ [panel]: layout.focus || !layout[panel], focus: false });
    }
  };
  const onResize = () => {
    viewport.cancelAnimationFrame(frame);
    frame = viewport.requestAnimationFrame(apply);
  };
  const onKey = (event) => {
    if (doc.querySelector(".modal")) return;
    if (event.key === "Escape") {
      if (drawerWasOpen) setSidebar(false);
      else if (layout.focus) change({ focus: false });
    }
    if (event.key !== "Tab" || !drawerWasOpen) return;
    const focusable = [
      ...sidebar.querySelectorAll("button, input, select, a[href]"),
    ].filter((element) => !element.disabled && element.getClientRects().length);
    const first = focusable[0],
      last = focusable.at(-1);
    if (event.shiftKey && doc.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && doc.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  };
  shell.addEventListener("click", onClick);
  viewport.addEventListener("resize", onResize);
  doc.addEventListener("keydown", onKey);
  apply();
  return () => {
    viewport.cancelAnimationFrame(frame);
    shell.removeEventListener("click", onClick);
    viewport.removeEventListener("resize", onResize);
    doc.removeEventListener("keydown", onKey);
  };
}

export function practiceKeyboard() {
  let whiteKeys = 0;
  const keys = [];
  const names = [
    "C",
    "C♯",
    "D",
    "D♯",
    "E",
    "F",
    "F♯",
    "G",
    "G♯",
    "A",
    "A♯",
    "B",
  ];
  for (let midi = 36; midi <= 96; midi++) {
    const black = [1, 3, 6, 8, 10].includes(midi % 12);
    const name = `${names[midi % 12]}${Math.floor(midi / 12) - 1}`;
    keys.push(
      `<button class="piano-key ${black ? "black" : "white"}" data-midi="${midi}" style="--key-left:${whiteKeys}" aria-label="试听 ${name}">${midi % 12 === 0 ? `<span>${name}</span>` : ""}</button>`,
    );
    if (!black) whiteKeys++;
  }
  return `<section id="practice-keyboard" class="practice-keyboard" aria-label="钢琴键盘"><div class="keyboard-caption"><span>C2 — C7 · 点击试听</span><button data-layout="keyboard" aria-controls="practice-keyboard" aria-label="收起键盘">收起键盘</button></div><div class="keyboard-scroll"><div class="piano-keys" style="--white-keys:${whiteKeys}">${keys.join("")}</div></div></section>`;
}
