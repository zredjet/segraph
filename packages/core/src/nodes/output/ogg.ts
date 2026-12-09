// output.ogg: Ogg Vorbis 圧縮書き出しノード（出力マーカー・Phase 4）

import { defineNode, p } from "../define";

export default defineNode({
  type: "output.ogg",
  summary: "Ogg Vorbis 形式（Godot / Web 向け軽量圧縮音声）として書き出す出力ノード",
  output: true,
  inputs: {
    in: { doc: "最終出力音声" },
  },
  params: {
    quality: p.number({
      default: 5,
      min: 0,
      max: 10,
      hardMin: -1,
      hardMax: 10,
      animatable: false,
      doc: "Vorbis VBR 品質（-1〜10、既定 5 は約 160kbps 相当）",
    }),
  },
});
