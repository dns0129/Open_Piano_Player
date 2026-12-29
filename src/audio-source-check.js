import { $, esc, icon } from "./ui.js";

// A local-only diagnostic, separate from transcription. Only an explicit
// link query sends share text to Pi. Capability checks send metadata only.
export function createAudioSourceCheck(api) {
  let share = "",
    open = false,
    result,
    error,
    pending;
  function view(file) {
    return `<details class="transcribe-check" ${open ? "open" : ""}>
      <summary>其他工具 · 查询音源链接</summary>
      <form id="audio-link-form">
        <label class="field">视频或音乐分享链接<textarea id="audio-link" rows="2" maxlength="6000" placeholder="粘贴视频链接或网易云分享文字" ${pending ? "disabled" : ""}>${esc(share)}</textarea></label>
        <p>仅查询来源。提交后分享文字会发送给 Pi 使用的 GPT-6.1 Sol high。</p>
        <button id="inspect-audio-link" class="button secondary" type="submit" ${pending ? "disabled" : ""}>${icon("external-link")}查询链接</button>
        <button id="check-direct-media" class="button secondary" type="button" ${!file || pending ? "disabled" : ""}>检查文件直传能力</button>
        <p>能力检查只读取文件名、类型和大小，不会提取或发送频谱。</p>
        ${pending ? '<button type="button" class="text-button" data-stop-check>取消查询</button>' : ""}
        <div class="audio-output-empty" role="status">
          ${error ? esc(error) : ""}
          ${result?.source ? `<p>${esc(result.source.message)} ${esc(result.source.songId)} ${esc(result.source.title)}</p>` : ""}
          ${result?.message ? `<p>${esc(result.message)}</p>` : ""}
        </div>
      </form></details>`;
  }
  function cancel() {
    pending?.abort();
    pending = null;
  }
  function reset() {
    cancel();
    open = false;
    share = "";
    result = error = null;
  }
  function bind(file) {
    const node = $(".transcribe-check");
    function update() {
      if (!node.isConnected) return;
      node.outerHTML = view(file);
      bind(file);
    }
    async function request(link) {
      if (pending) return;
      open = true;
      result = null;
      error = "";
      if (link && !share.trim()) {
        error = "请粘贴视频或音乐分享链接。";
        update();
        return;
      }
      const controller = (pending = new AbortController());
      update();
      try {
        const output = link
          ? await api(
              "/api/audio/inspect-link",
              { share: share.trim() },
              controller.signal,
            )
          : await api(
              "/api/audio/direct-capability",
              { name: file.name, size: file.size, type: file.type },
              controller.signal,
            );
        if (controller.signal.aborted) return;
        if (
          link &&
          (output.provider !== "pi" ||
            output.model !== "gpt-6.1-sol" ||
            output.reasoningEffort !== "high" ||
            !Array.isArray(output.requestAudit) ||
            !output.requestAudit.length ||
            output.requestAudit.some(
              (item) =>
                item.model !== "gpt-6.1-sol" || item.reasoningEffort !== "high",
            ))
        )
          throw new Error("无法确认 Pi 的模型和思考强度，本次结果未使用。");
        result = output;
      } catch (cause) {
        if (controller.signal.aborted) return;
        error = cause.message || "未能完成查询，请重试。";
      } finally {
        if (pending === controller) {
          pending = null;
          const active = $(".transcribe-check");
          if (active) {
            active.outerHTML = view(file);
            bind(file);
          }
        }
      }
    }
    node.ontoggle = () => {
      if (node.isConnected) open = node.open;
    };
    $("#audio-link").oninput = (event) => {
      share = event.target.value;
    };
    $("#audio-link-form").onsubmit = (event) => {
      event.preventDefault();
      void request(true);
    };
    $("#check-direct-media").onclick = () => file && void request(false);
    $("[data-stop-check]")?.addEventListener("click", () => {
      cancel();
      update();
    });
  }
  return { view, bind, reset, cancel };
}
