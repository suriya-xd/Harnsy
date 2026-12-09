import type { WebviewToHost } from "../../src/protocol";

declare function acquireVsCodeApi(): { postMessage(msg: unknown): void };

const api = acquireVsCodeApi();

/** Sends a message to the extension host. The webview never mutates the plan itself. */
export function post(msg: WebviewToHost): void {
  api.postMessage(msg);
}
