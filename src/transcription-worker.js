import { transcribeSamples } from "../lib/transcription.mjs";

// Dedicated worker. Terminating it releases the model and cancels inference.
globalThis.onmessage = async (event) => {
  if (event.data?.type !== "transcribe") return;
  try {
    const result = await transcribeSamples(
      new Float32Array(event.data.samples),
      {
        ...event.data.options,
        onProgress: (progress) =>
          globalThis.postMessage({ type: "progress", progress }),
      },
    );
    globalThis.postMessage({ type: "result", result });
  } catch (error) {
    globalThis.postMessage({
      type: "error",
      error: {
        name: error.name,
        message: error.message || "音频识别失败。",
        stack: error.stack,
      },
    });
  }
};
