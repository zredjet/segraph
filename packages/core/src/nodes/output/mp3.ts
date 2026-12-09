// output.mp3: MP3 圧縮書き出しノード（出力マーカー・Phase 4）

import { defineNode, p } from "../define";

export default defineNode({
  type: "output.mp3",
  summary: "MP3 形式（Web / モバイル汎用圧縮音声）として書き出す出力ノード",
  output: true,
  inputs: {
    in: { doc: "最終出力音声" },
  },
  params: {
    bitrate: p.enum({
      values: ["96", "128", "160", "192", "256", "320"],
      default: "192",
      doc: "固定ビットレート（kbps）",
    }),
  },
});
