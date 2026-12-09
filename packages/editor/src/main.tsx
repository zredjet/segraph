// ローカル GUI エディタのエントリポイント。
// 外部通信ゼロ：IBM Plex フォントと Aizome トークン・React Flow スタイルをすべて自サーバーから配信する。

import "@xyflow/react/dist/style.css";
import "aizome-tokens.css";
import "./aizome/fonts.css";
import "./aizome/components.css";
import "./styles.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AudioEngine } from "./audio/engine";
import { DocumentStore } from "./sync/document";
import { httpTransport } from "./sync/transport";
import { App } from "./ui/App";
import { UiStore, type Editor } from "./ui/state";

const transport = httpTransport();
const engine = new AudioEngine();
const doc = new DocumentStore(transport);
const ui = new UiStore(engine);
const editor: Editor = { doc, engine, ui };

void doc.start();

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App editor={editor} transport={transport} />
    </StrictMode>,
  );
}
