// dyn.transient: アタック／サステイン独立強調トランジェントシェイパー（爆発・斬撃・打撃のキレ用）

import { clamp, createStereoBuffer, dbToGain } from "../../dsp/buffer";
import { defineNode, p } from "../define";

const SPEED_PRESETS: Readonly<Record<string, { fastAtk: number; slowAtk: number; rel: number }>> = {
  fast: { fastAtk: 0.0005, slowAtk: 0.012, rel: 0.045 },
  medium: { fastAtk: 0.0015, slowAtk: 0.028, rel: 0.09 },
  slow: { fastAtk: 0.004, slowAtk: 0.055, rel: 0.16 },
};

export default defineNode({
  type: "dyn.transient",
  summary: "トランジェントシェイパー（アタックのキレとサステインの余韻を独立に増減）。爆発・斬撃・打撃の輪郭出し用",
  inputs: {
    in: { doc: "入力音声" },
  },
  params: {
    attack: p.number({ default: 6, min: -12, max: 18, hardMin: -24, hardMax: 24, unit: "dB", animatable: false, doc: "アタック（立ち上がり瞬間）の増減" }),
    sustain: p.number({ default: 0, min: -18, max: 12, hardMin: -24, hardMax: 24, unit: "dB", animatable: false, doc: "サステイン（余韻・胴鳴り）の増減" }),
    speed: p.enum({ values: ["fast", "medium", "slow"], default: "medium", doc: "検出エンベロープの反応速度" }),
  },
  example: {
    attack: 8,
    sustain: -3,
    speed: "fast",
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const out = createStereoBuffer(ctx.totalSamples);
    const attackDb = ctx.number("attack").first();
    const sustainDb = ctx.number("sustain").first();
    const preset = SPEED_PRESETS[ctx.enum("speed")] ?? SPEED_PRESETS.medium!;
    const sr = ctx.sampleRate;

    const cFastAtk = Math.exp(-1 / Math.max(1, preset.fastAtk * sr));
    const cSlowAtk = Math.exp(-1 / Math.max(1, preset.slowAtk * sr));
    const cFastRel = Math.exp(-1 / Math.max(1, (preset.rel * 0.5) * sr));
    const cSlowRel = Math.exp(-1 / Math.max(1, (preset.rel * 1.6) * sr));
    const cSmooth = Math.exp(-1 / Math.max(1, 0.002 * sr));

    let envFast = 0;
    let envSlow = 0;
    let smoothGain = 1;

    for (let i = 0; i < ctx.totalSamples; i++) {
      const l = src.left[i]!;
      const r = src.right[i]!;
      const det = Math.max(Math.abs(l), Math.abs(r));

      envFast = det > envFast
        ? det + cFastAtk * (envFast - det)
        : det + cFastRel * (envFast - det);
      envSlow = det > envSlow
        ? det + cSlowAtk * (envSlow - det)
        : det + cSlowRel * (envSlow - det);

      const denom = envFast + envSlow + 1e-6;
      const diff = envFast - envSlow;
      // 立ち上がり区間（envFast > envSlow）は attackDb、減衰・持続区間（envSlow > envFast）は sustainDb を適用
      let targetDb = 0;
      if (diff > 0) {
        const ratio = clamp((diff / denom) * 2.2, 0, 1);
        targetDb = attackDb * ratio;
      } else {
        const ratio = clamp((-diff / denom) * 2.2, 0, 1);
        targetDb = sustainDb * ratio;
      }

      const targetGain = dbToGain(targetDb);
      smoothGain = targetGain + cSmooth * (smoothGain - targetGain);
      out.left[i] = l * smoothGain;
      out.right[i] = r * smoothGain;
    }

    return out;
  },
});
