// output.wav: PCM / 32-bit Float WAV 書き出しノード（出力マーカー・Wave 25 商業納品対応）

import { defineNode, p } from "../define";

export default defineNode({
  type: "output.wav",
  summary: "非圧縮リニア PCM（16/24-bit）または 32-bit Float の WAV ファイルとして書き出す出力ノード",
  output: true,
  inputs: {
    in: { doc: "最終出力音声" },
  },
  params: {
    bitDepth: p.enum({ values: ["16", "24", "32f"], default: "16", doc: "量子化ビット深度（16 / 24 bit 整数 PCM、または 32f＝32-bit IEEE Float）" }),
    dither: p.enum({ values: ["none", "tpdf"], default: "none", doc: "16/24-bit 量子化時の決定的ディザ（none / tpdf。32f 時は無適用）" }),
  },
});
