// output.wav: PCM WAV 書き出しノード（出力マーカー）

import { defineNode, p } from "../define";

export default defineNode({
  type: "output.wav",
  summary: "非圧縮リニア PCM の WAV ファイルとして書き出す出力ノード",
  output: true,
  inputs: {
    in: { doc: "最終出力音声" },
  },
  params: {
    bitDepth: p.enum({ values: ["16", "24"], default: "16", doc: "量子化ビット深度（16 または 24 bit）" }),
  },
});
