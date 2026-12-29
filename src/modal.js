import { $, esc, icon, refreshIcons } from "./ui.js";

// One dialog at a time. Every open or close bumps the epoch, so asynchronous work
// started for a dialog can tell that it was closed or replaced in the meantime.
export function createModal({ state, player }) {
  let cleanup = null,
    epoch = 0,
    opener,
    background;
  function closeModal() {
    epoch++;
    cleanup?.();
    cleanup = null;
    if (state.busy) {
      state.abort?.abort();
      state.busy = false;
    }
    $("#modal-root").innerHTML = "";
    if (background?.isConnected) background.inert = false;
    const previous = opener;
    background = opener = null;
    if (previous?.isConnected) previous.focus({ preventScroll: true });
  }
  // Closing while recognition runs discards the model request, so ask first.
  function requestCloseModal() {
    if (
      state.busy &&
      !confirm("识谱仍在进行，关闭将取消本次识别。确定关闭吗？")
    )
      return;
    closeModal();
  }
  function modal(title, body, subtitle = "") {
    epoch++;
    cleanup?.();
    cleanup = null;
    player.pause();
    const root = $("#modal-root");
    if (!root.firstElementChild) {
      opener = document.activeElement;
      background = $(".app-shell:not([inert])");
      if (background) background.inert = true;
    }
    root.innerHTML = `<div class="modal-backdrop"><section class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="modal-heading"><div><h2>${esc(title)}</h2>${subtitle ? `<p>${esc(subtitle)}</p>` : ""}</div><button id="modal-close" class="icon-button" aria-label="关闭">${icon("x")}</button></div><div class="modal-body">${body}</div></section></div>`;
    refreshIcons();
    $("#modal-close").onclick = requestCloseModal;
    $(".modal-backdrop").onclick = (e) => {
      if (e.target === e.currentTarget && !state.busy) closeModal();
    };
    // Keep the original opener when switching from export to print. Re-read
    // enabled controls on Tab, since PDF preparation changes them in place.
    const dialog = $(".modal", root);
    dialog.addEventListener("keydown", (event) => {
      if (
        event.key !== "Tab" ||
        event.defaultPrevented ||
        event.target.closest("dialog[open]")
      )
        return;
      const controls = [
        ...dialog.querySelectorAll(
          "button, input, select, textarea, summary, a[href], [tabindex], [contenteditable=true]",
        ),
      ].filter(
        (element) =>
          element.tabIndex >= 0 &&
          !element.matches(":disabled") &&
          !element.closest("[inert]") &&
          element.getClientRects().length &&
          getComputedStyle(element).visibility === "visible",
      );
      const first = controls[0],
        last = controls.at(-1);
      if (document.activeElement === (event.shiftKey ? first : last)) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    });
    $("#modal-close", root).focus({ preventScroll: true });
  }
  return {
    modal,
    closeModal,
    requestCloseModal,
    modalEpoch: () => epoch,
    setModalCleanup: (fn) => {
      cleanup = fn;
    },
  };
}
