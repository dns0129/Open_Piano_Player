import { $, $$, esc, icon, read } from "./ui.js";
import { readScoreDocument } from "../lib/score-document.ts";
import { deliverFile, sharesFiles, toFile } from "./file-delivery.js";
import {
  normalizePrintStyle,
  printStylePreferences,
  PRINT_DEFAULTS,
  PRINT_TEXT_FONTS,
  PRINT_MUSIC_FONTS,
  PRINT_PAGE_STYLES,
} from "../lib/score-print-style.mjs";

export function practiceTitle(title) {
  return title
    .replace(
      /\s*·\s*(?:AI\s*草稿\s*(?:待校对|[（(]待校对[）)])|逐行人工确认)\s*$/u,
      "",
    )
    .trim();
}

export function createScoreOutput({
  state,
  modal,
  closeModal,
  originalNotation,
  toast,
}) {
  function openPrintScore() {
    const score = structuredClone(state.score),
      sourceNotation = originalNotation();
    score.title = practiceTitle(score.title);
    const appearance = normalizePrintStyle(
      read("qinban-print-appearance-v1", {}),
      score,
    );
    const options = (values) =>
      Object.entries(values)
        .map(
          ([value, label]) =>
            `<option value="${esc(value)}">${esc(typeof label === "object" ? label.label : label)}</option>`,
        )
        .join("");
    const field = (label, name, values) =>
      `<label class="field">${label}<select data-print-setting="${name}" aria-label="${label}">${options(values)}</select></label>`;
    const input = (label, name, max) =>
      `<label class="field print-wide">${label}<input data-print-setting="${name}" aria-label="${label}" maxlength="${max}"></label>`;
    const number = (label, name, min, max) =>
      `<label class="field">${label}<input type="number" data-print-setting="${name}" aria-label="${label}" min="${min}" max="${max}" step="1"></label>`;
    modal(
      "打印与保存 PDF",
      `<div class="score-print-workspace"><div class="score-print-controls">
      <div class="print-settings-grid">
        <label class="field">乐谱形式<select id="print-score-mode">${score.instrument === "guitar" ? '<option value="tab">吉他六线谱</option>' : '<option value="staff">五线谱</option><option value="numbered">简谱</option>'}${sourceNotation ? '<option value="source">原图参考</option>' : ""}</select></label>
        ${field("谱面样式", "pageStyle", PRINT_PAGE_STYLES)}
        ${input("标题", "title", 140)}
      </div>
      <details class="print-details" ${matchMedia("(min-width: 900px) and (min-height: 720px)").matches ? "open" : ""}>
        <summary>字体、署名与页面设置</summary>
        <div class="print-settings-grid">
          ${field("文字字体", "textFont", PRINT_TEXT_FONTS)}${field("五线谱符号字体", "musicFont", PRINT_MUSIC_FONTS)}
          ${input("副标题（可选）", "subtitle", 140)}
          ${field("标题位置", "headerFormat", { center: "居中", left: "左对齐", framed: "带边框" })}${number("标题字号", "titleSize", 18, 34)}
          ${input("署名", "credit", 120)}
          <label class="field">署名标签<input data-print-setting="creditLabel" aria-label="署名标签" maxlength="16" placeholder="作曲、编配等"></label>
          ${field("署名位置", "creditPosition", { right: "右侧", left: "左侧", center: "居中", "under-title": "标题下方", hidden: "隐藏署名" })}
          ${number("页边距（mm）", "marginMM", 10, 24)}${number("谱面大小（%）", "scoreScale", 80, 120)}
          <label class="compact-toggle"><input type="checkbox" data-print-setting="showDetails">拍号与速度</label>
          <label class="compact-toggle"><input type="checkbox" data-print-setting="showPageNumbers">页码</label>
        </div>
        <p class="form-note">保留外观设置。标题和署名只用于本次导出。</p>
        <button type="button" class="text-button" id="print-reset">恢复默认外观</button>
      </details>
      <p id="print-source-note" class="form-note" hidden>原图内的文字和署名会保留。标题和署名设置只影响新页眉。</p>
      </div>
      <div class="score-print-preview">
        <div class="print-preview-caption"><strong>首页预览</strong><span id="print-preview-status" role="status" aria-live="polite">正在排版…</span></div>
        <div id="print-preview-paper" aria-label="乐谱打印首页预览"></div>
      </div></div>
      <div class="print-score-footer">
        <p id="print-score-status" class="form-note" role="status" aria-live="polite"></p>
        <div class="print-score-actions">
          <button class="button primary" data-score-output="pdf">${icon("download")}保存 PDF</button>
          <button class="button primary" id="print-handoff" hidden>${icon("arrow-up-right")}<span>分享 PDF</span></button>
          <button class="button secondary" data-score-output="print">${icon("printer")}打印乐谱</button>
        </div>
      </div>`,
    );
    const select = $("#print-score-mode"),
      status = $("#print-score-status"),
      previewStatus = $("#print-preview-status"),
      paper = $("#print-preview-paper");
    const controls = $$("[data-print-setting]"),
      buttons = $$("[data-score-output]");
    const reset = $("#print-reset"),
      sourceNote = $("#print-source-note");
    status.closest(".modal").classList.add("score-print-modal");
    select.value =
      score.instrument === "guitar"
        ? "tab"
        : state.mode === "source" && sourceNotation
          ? "source"
          : state.mode === "numbered"
            ? "numbered"
            : "staff";
    function apply(values) {
      controls.forEach((control) => {
        const value = values[control.dataset.printSetting];
        if (control.type === "checkbox") control.checked = value;
        else control.value = value;
      });
    }
    function settings() {
      return normalizePrintStyle(
        Object.fromEntries(
          controls.map((control) => [
            control.dataset.printSetting,
            control.type === "checkbox" ? control.checked : control.value,
          ]),
        ),
        score,
      );
    }
    function savePreferences() {
      try {
        localStorage.setItem(
          "qinban-print-appearance-v1",
          JSON.stringify(printStylePreferences(settings())),
        );
      } catch {
        /* Export still works when preference storage is unavailable. */
      }
    }
    function sourceControls() {
      const source = select.value === "source";
      controls.forEach((control) => {
        if (control.dataset.printSetting === "musicFont")
          control.disabled = select.value !== "staff";
        if (control.dataset.printSetting === "scoreScale")
          control.disabled = source;
      });
      sourceNote.hidden = !source;
    }
    apply(appearance);
    sourceControls();
    let revision = 0,
      timer,
      working = false,
      again = false,
      busy = false;
    async function updatePreview() {
      if (!status.isConnected || busy) return;
      if (working) {
        again = true;
        return;
      }
      working = true;
      const epoch = revision;
      previewStatus.textContent = "正在排版…";
      try {
        const { layoutScorePages } = await import("./score-print.js");
        const layout = await layoutScorePages(score, {
          mode: select.value,
          sourceNotation,
          appearance: settings(),
          preview: true,
          showFingering: state.showFingering,
        });
        if (!status.isConnected || epoch !== revision || busy) return;
        const canvas = await layout.render(0);
        if (!status.isConnected || epoch !== revision || busy) return;
        canvas.setAttribute("role", "img");
        canvas.setAttribute("aria-label", "自定义乐谱首页");
        paper.replaceChildren(canvas);
        previewStatus.textContent = "已更新";
      } catch (error) {
        if (status.isConnected && epoch === revision && !busy) {
          paper.replaceChildren();
          previewStatus.textContent = `预览失败：${error.message || "请重试"}`;
        }
      } finally {
        working = false;
        if (again) {
          again = false;
          void updatePreview();
        }
      }
    }
    function changed() {
      revision++;
      clearTimeout(timer);
      forget();
      status.textContent = "";
      previewStatus.textContent = "等待更新…";
      savePreferences();
      timer = setTimeout(updatePreview, 450);
    }
    controls.forEach((control) => {
      control.oninput = changed;
      control.onchange = () => {
        if (control.type === "number")
          control.value = settings()[control.dataset.printSetting];
        changed();
      };
    });
    select.onchange = () => {
      sourceControls();
      changed();
    };
    reset.onclick = () => {
      const current = settings();
      apply(
        normalizePrintStyle(
          {
            ...PRINT_DEFAULTS,
            title: current.title,
            subtitle: current.subtitle,
            credit: current.credit,
            creditLabel: current.creditLabel,
          },
          score,
        ),
      );
      sourceControls();
      changed();
    };
    void updatePreview();
    // On a phone or tablet the finished PDF goes to the system share sheet,
    // which is also where printing lives there. A share must start from a tap,
    // and building the PDF outlasts the tap that asked for it, so the result
    // waits behind one more button.
    const handoff = $("#print-handoff");
    let ready = null;
    function forget() {
      ready = null;
      handoff.hidden = true;
      for (const button of buttons) button.hidden = false;
    }
    async function hand(file, pages, print) {
      const epoch = revision;
      const outcome = await deliverFile(file);
      if (!status.isConnected || revision !== epoch) return;
      forget();
      if (outcome === "needs-tap" || outcome === "cancelled") {
        ready = { file, pages, print };
        const replace = print ? "print" : "pdf";
        for (const button of buttons)
          button.hidden = button.dataset.scoreOutput === replace;
        handoff.hidden = false;
        handoff.lastElementChild.textContent = print
          ? "分享并打印"
          : "分享 PDF";
        status.textContent =
          outcome === "cancelled"
            ? "已取消分享，可以重试。"
            : print
              ? "PDF 已生成。请在分享面板中选择「打印」。"
              : `已生成 ${pages} 页。点「分享 PDF」保存到文件或发送。`;
        return;
      }
      status.textContent =
        outcome === "shared"
          ? `PDF 共 ${pages} 页，已交给系统分享面板${print ? "，可在其中选择「打印」" : ""}。`
          : `PDF 已生成，共 ${pages} 页。`;
    }
    handoff.onclick = async () => {
      if (!ready || busy || handoff.disabled) return;
      const current = ready;
      handoff.disabled = true;
      try {
        await hand(current.file, current.pages, current.print);
      } catch (error) {
        if (status.isConnected && ready === current)
          status.textContent = `分享失败，${error.message || "请重试。"}`;
      } finally {
        handoff.disabled = false;
      }
    };
    buttons.forEach(
      (button) =>
        (button.onclick = async () => {
          busy = true;
          revision++;
          clearTimeout(timer);
          forget();
          [...buttons, ...controls, select, reset].forEach(
            (control) => (control.disabled = true),
          );
          status.textContent = "正在排版整首乐谱，请稍候…";
          const appearance = settings();
          const print = button.dataset.scoreOutput === "print";
          try {
            const { layoutScorePages, scorePagesPDF, printScorePages } =
              await import("./score-print.js");
            const layout = await layoutScorePages(score, {
              mode: select.value,
              sourceNotation,
              appearance,
              showFingering: state.showFingering,
            });
            if (!status.isConnected) return;
            if (print && !sharesFiles()) {
              await printScorePages(layout, appearance.title);
              status.textContent = `已打开打印窗口，共 ${layout.count} 页。`;
            } else {
              const bytes = await scorePagesPDF(
                layout,
                appearance.title,
                (done, total) => {
                  status.textContent = `正在生成第 ${done} / ${total} 页…`;
                },
              );
              if (!status.isConnected) return;
              await hand(
                toFile(
                  bytes,
                  appearance.title.replace(/[\\/:*?"<>|]/g, "_") + ".pdf",
                  "application/pdf",
                ),
                layout.count,
                print,
              );
            }
          } catch (error) {
            status.textContent = `导出失败：${error.message || "请重试"}`;
          } finally {
            busy = false;
            [...buttons, ...controls, select, reset].forEach(
              (control) => (control.disabled = false),
            );
            sourceControls();
            if (
              status.isConnected &&
              ["正在排版…", "等待更新…"].includes(previewStatus.textContent)
            )
              void updatePreview();
          }
        }),
    );
  }
  function openExport() {
    const guitar = state.section === "guitar";
    const pdfForms = [guitar ? "吉他六线谱" : "简谱、五线谱"];
    if (originalNotation()) pdfForms.push("原图");
    modal(
      "导出乐谱",
      `<div class="export-options">
        <button data-format="xml">${icon("file-music")}<span>MusicXML<small>${guitar ? "吉他五线谱，按实际音高导出" : "双手五线谱，可用 MuseScore 编辑"}</small></span>${icon("download")}</button>
        <button data-format="midi">${icon("piano")}<span>MIDI<small>${guitar ? "吉他" : "钢琴"}音轨，保留原谱速度</small></span>${icon("download")}</button>
        <button data-format="json">${icon("book-open")}<span>琴伴乐谱 JSON<small>保留乐谱数据，可重新导入琴伴</small></span>${icon("download")}</button>
        <button data-format="print">${icon("printer")}<span>打印与保存 PDF<small>${pdfForms.join("、")}，按 A4 分页</small></span>${icon("arrow-up-right")}</button>
      </div>`,
      state.score.title,
    );
    // Exporters bring the MIDI and MusicXML libraries. Fetch them while the
    // dialog is read: a share sheet only opens shortly after the tap.
    const exporters = import("../lib/exporters.mjs");
    exporters.catch(() => {});
    // Files a share sheet refused for want of a fresh tap, by format.
    const prepared = new Map();
    $$("[data-format]").forEach(
      (b) =>
        (b.onclick = async () => {
          const format = b.dataset.format;
          if (format === "print") return openPrintScore();
          try {
            let file = prepared.get(format);
            if (!file) {
              const name = state.score.title.replace(/[\\/:*?"<>|]/g, "_");
              if (format === "json")
                file = toFile(
                  JSON.stringify(readScoreDocument(state.score), null, 2),
                  name + ".json",
                  "application/json",
                );
              else {
                const { exportMusicXML, exportMidi } = await exporters;
                file =
                  format === "xml"
                    ? toFile(
                        exportMusicXML(state.score),
                        name + ".musicxml",
                        "application/vnd.recordare.musicxml+xml",
                      )
                    : toFile(
                        exportMidi(state.score),
                        name + ".mid",
                        "audio/midi",
                      );
              }
            }
            const outcome = await deliverFile(file);
            if (outcome === "needs-tap") {
              prepared.set(format, file);
              if (b.isConnected)
                b.querySelector("small").textContent =
                  "已准备好 · 再点一次保存";
            } else if (outcome !== "cancelled") {
              prepared.delete(format);
              toast(outcome === "shared" ? "已交给系统分享面板" : "已导出乐谱");
            }
          } catch (e) {
            toast(e.message, true);
          }
        }),
    );
  }

  return { openExport, openPrintScore };
}
