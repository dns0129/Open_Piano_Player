// WebKit can keep the previous orientation's dvh while its layout viewport
// has already rotated. Read the new window before painting the transport.
// Don't reflow the whole score in response to a user zooming the page.
export function trackViewport(win) {
  const root = win.document.documentElement;
  const visual = win.visualViewport;
  let lastHeight;
  const sync = () => {
    const { innerHeight, innerWidth } = win;
    if (!innerHeight || (visual && Math.abs(visual.scale - 1) > 0.01)) return;
    // During an orientation change, the visual viewport can still describe
    // the old window. Only account for a soft keyboard if widths agree.
    const sameWidth = visual && Math.abs(visual.width - innerWidth) < 2;
    const height =
      sameWidth && visual.height > 0
        ? Math.min(innerHeight, visual.height)
        : innerHeight;
    if (height === lastHeight) return;
    root.style.setProperty("--app-height", height + "px");
    lastHeight = height;
  };
  sync();
  win.addEventListener("resize", sync);
  win.addEventListener("pageshow", sync);
  visual?.addEventListener("resize", sync);
  return () => {
    win.removeEventListener("resize", sync);
    win.removeEventListener("pageshow", sync);
    visual?.removeEventListener("resize", sync);
    root.style.removeProperty("--app-height");
  };
}

if (typeof window !== "undefined") trackViewport(window);
