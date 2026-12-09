// phys.crowd — 酒場のざわめき・大歓声・拍手・軍隊行進・羽虫の大群・鳥の群れを多エージェント物理で合成する群集エンジン（loop: true 自動シームレス）。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

function snapLoopHz(hz: number, duration: number, isLoop: boolean): number {
  if (!isLoop || duration <= 1e-6) return hz;
  return Math.max(1, Math.round(hz * duration)) / duration;
}

interface MurmurAgent {
  phase: number;
  basePitch: number;
  syllableHz: number;
  syllablePh: number;
  panL: number;
  panR: number;
  f1: ZdfSvf;
  f2: ZdfSvf;
  amp: number;
  breathMix: number;
}

interface ClapAgent {
  nextIdx: number;
  rateHz: number;
  age: number;
  tauSamp: number;
  amp: number;
  panL: number;
  panR: number;
  bp: ZdfSvf;
}

interface SwarmAgent {
  phase: number;
  baseHz: number;
  modHz: number;
  modPh: number;
  panHz: number;
  panPh: number;
  amp: number;
}

export default defineNode({
  type: "phys.crowd",
  summary: "酒場のざわめき・大歓声・拍手・軍隊行進・羽虫の大群・鳥の群れを複数個体の非同期エージェントで合成する群集エンジン（loop: true 自動シームレス）",
  inputs: {},
  params: {
    model: p.enum({
      values: ["tavern_murmur", "stadium_cheer", "applause", "marching_army", "insect_swarm", "flock_wings"],
      default: "tavern_murmur",
      doc: "群集モデル（tavern_murmur=酒場/街のざわめき, stadium_cheer=大歓声, applause=拍手喝采, marching_army=軍隊行進, insect_swarm=羽虫の大群, flock_wings=鳥群の羽ばたき）",
    }),
    density: p.number({
      default: 0.85,
      min: 0.15,
      max: 1.5,
      hardMin: 0.1,
      hardMax: 2.0,
      animatable: false,
      doc: "個体数・群集の密度",
    }),
    energy: p.number({
      default: 0.9,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      doc: "活気・勢い（アニメーションで歓声の沸き上がりや行進の接近を描く）",
    }),
    pace: p.number({
      default: 1.0,
      min: 0.4,
      max: 2.2,
      hardMin: 0.25,
      hardMax: 3.5,
      animatable: false,
      doc: "話速・拍手テンポ・行進歩速・羽ばたき速度の倍率",
    }),
    spread: p.number({
      default: 0.84,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "群集の左右ステレオ広がり",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "乱数の種",
    }),
    gain: p.number({
      default: 0,
      min: -48,
      max: 12,
      hardMin: -96,
      hardMax: 24,
      unit: "dB",
      doc: "出力ゲイン",
    }),
  },
  example: {
    model: "tavern_murmur",
    density: 0.92,
    energy: 0.95,
    pace: 1.0,
    spread: 0.84,
    seed: 55,
  },
  process(ctx) {
    const modelName = ctx.enum("model");
    const density = clamp(ctx.number("density").first(), 0.1, 2.0);
    const energyStream = ctx.number("energy");
    const pace = clamp(ctx.number("pace").first(), 0.25, 3.5);
    const spread = clamp(ctx.number("spread").first(), 0, 1);
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const dur = Math.max(0.1, ctx.duration);
    const out = createStereoBuffer(total);
    const rng = new Prng(seedMix(seed, 0xc40d0001));
    let eventRng = new Prng(seedMix(seed, 0xc40de001));
    const tau = Math.PI * 2;

    const dcL = new DcBlocker(sr, 26);
    const dcR = new DcBlocker(sr, 26);

    // 1) 会話ざわめき・大歓声（14 名の非同期フォルマント話者＋室内気息ベッド）
    const isVocalCrowd = modelName === "tavern_murmur" || modelName === "stadium_cheer";
    const vocalCount = isVocalCrowd ? clamp(Math.round(11 * density), 5, 16) : 0;
    const vocalAgents: MurmurAgent[] = [];
    for (let a = 0; a < vocalCount; a++) {
      const isFemale = a % 2 === 1;
      const pitch = (isFemale ? 185 + rng.nextFloat() * 65 : 102 + rng.nextFloat() * 48) * (modelName === "stadium_cheer" ? 1.28 : 1.0);
      const sylHz = snapLoopHz((2.1 + rng.nextFloat() * 3.4) * pace, dur, ctx.loop);
      const [pL, pR] = panGains(rng.nextBipolar() * 0.88 * spread);
      const f1 = new ZdfSvf();
      const f2 = new ZdfSvf();
      const f1Hz = (isFemale ? 480 : 380) + rng.nextFloat() * 280;
      const f2Hz = (isFemale ? 1350 : 1050) + rng.nextFloat() * 880;
      f1.setParams("bandpass", f1Hz, 4.8, 0, sr);
      f2.setParams("bandpass", f2Hz, 5.8, 0, sr);
      vocalAgents.push({
        phase: rng.nextFloat(),
        basePitch: pitch,
        syllableHz: sylHz,
        syllablePh: rng.nextFloat() * tau,
        panL: pL,
        panR: pR,
        f1,
        f2,
        amp: 0.65 + rng.nextFloat() * 0.55,
        breathMix: modelName === "stadium_cheer" ? 0.45 : 0.25,
      });
    }

    // 2) 拍手喝采（24 名の非同期ハンドクラップ）
    const clapCount = modelName === "applause" ? clamp(Math.round(20 * density), 8, 28) : 0;
    const clapAgents: ClapAgent[] = [];
    for (let a = 0; a < clapCount; a++) {
      const rate = (3.1 + rng.nextFloat() * 2.1) * pace;
      const [pL, pR] = panGains(rng.nextBipolar() * 0.9 * spread);
      const bp = new ZdfSvf();
      bp.setParams("bandpass", clamp(820 + rng.nextFloat() * 2150, 500, 4200), 1.45 + rng.nextFloat() * 1.4, 0, sr);
      clapAgents.push({
        nextIdx: Math.round(rng.nextFloat() * (sr / rate)),
        rateHz: rate,
        age: 99999,
        tauSamp: Math.round(sr * (0.005 + rng.nextFloat() * 0.007)),
        amp: 0.45 + rng.nextFloat() * 0.65,
        panL: pL,
        panR: pR,
        bp,
      });
    }

    // 3) 軍隊行進（同期歩調＋16 名の微小ジッター着地ブーツ＋金属装備ジャラッ）
    const marchBoots = modelName === "marching_army" ? clamp(Math.round(14 * density), 6, 20) : 0;
    const stepHz = snapLoopHz(1.65 * pace, dur, ctx.loop);
    const bootJitterSec = new Float64Array(marchBoots);
    const bootPanL = new Float64Array(marchBoots);
    const bootPanR = new Float64Array(marchBoots);
    const bootWeight = new Float64Array(marchBoots);
    for (let b = 0; b < marchBoots; b++) {
      bootJitterSec[b] = (rng.nextFloat() * 0.055) / Math.max(0.5, pace);
      const [pL, pR] = panGains(rng.nextBipolar() * 0.85 * spread);
      bootPanL[b] = pL;
      bootPanR[b] = pR;
      bootWeight[b] = 0.55 + rng.nextFloat() * 0.65;
    }
    const marchLowBp = new ZdfSvf();
    const marchGritBp = new ZdfSvf();
    const marchClinkBp = new ZdfSvf();
    marchLowBp.setParams("bandpass", 118, 1.35, 0, sr);
    marchGritBp.setParams("bandpass", 1650, 1.15, 0, sr);
    marchClinkBp.setParams("bandpass", 4400, 3.8, 0, sr);

    // 4) 羽虫の大群 / 鳥群の羽ばたき（16 エージェントの非同期ステレオ旋回）
    const isSwarm = modelName === "insect_swarm" || modelName === "flock_wings";
    const swarmCount = isSwarm ? clamp(Math.round(14 * density), 6, 18) : 0;
    const swarmAgents: SwarmAgent[] = [];
    for (let a = 0; a < swarmCount; a++) {
      const baseHz =
        modelName === "insect_swarm"
          ? (155 + rng.nextFloat() * 145) * pace
          : snapLoopHz((4.8 + rng.nextFloat() * 4.4) * pace, dur, ctx.loop);
      swarmAgents.push({
        phase: rng.nextFloat(),
        baseHz,
        modHz: snapLoopHz(0.8 + rng.nextFloat() * 2.2, dur, ctx.loop),
        modPh: rng.nextFloat() * tau,
        panHz: snapLoopHz(0.35 + rng.nextFloat() * 0.9, dur, ctx.loop),
        panPh: rng.nextFloat() * tau,
        amp: 0.45 + rng.nextFloat() * 0.65,
      });
    }
    const wingLpL = new ZdfSvf();
    const wingLpR = new ZdfSvf();
    const insectBpL = new ZdfSvf();
    const insectBpR = new ZdfSvf();
    wingLpL.setParams("bandpass", 340, 0.95, 0, sr);
    wingLpR.setParams("bandpass", 375, 0.95, 0, sr);
    insectBpL.setParams("bandpass", 1450, 1.2, 0, sr);
    insectBpR.setParams("bandpass", 1620, 1.2, 0, sr);

    // 群集の室内空気ベッド（tavern / cheer の一体感）
    const roomBedBpL = new ZdfSvf();
    const roomBedBpR = new ZdfSvf();
    roomBedBpL.setParams("bandpass", modelName === "stadium_cheer" ? 950 : 620, 0.85, 0, sr);
    roomBedBpR.setParams("bandpass", modelName === "stadium_cheer" ? 1050 : 680, 0.85, 0, sr);

    let prevStepPhase = ctx.loop ? 0.5 : 0;
    const bootAge = new Int32Array(marchBoots).fill(99999);
    const bootDelay = new Int32Array(marchBoots).fill(-1);
    const updateStride = 64;

    for (let i = 0; i < total; i++) {
      if (ctx.loop && ctx.numSamples > 0 && i % ctx.numSamples === 0) {
        eventRng = new Prng(seedMix(seed, 0xc40de001));
        for (let a = 0; a < clapCount; a++) {
          clapAgents[a]!.nextIdx = i + Math.round(eventRng.nextFloat() * (sr / clapAgents[a]!.rateHz));
        }
      }

      const t = i / sr;
      const energy = clamp(energyStream.at(i), 0, 2.0);
      const g = dbToGain(gainStream.at(i));
      const n1 = rng.nextBipolar();
      const n2 = rng.nextBipolar();

      let sumL = 0;
      let sumR = 0;

      if (isVocalCrowd) {
        for (let a = 0; a < vocalCount; a++) {
          const ag = vocalAgents[a]!;
          const sylWave = Math.sin(t * ag.syllableHz * tau + ag.syllablePh);
          // 話し声の語節オンオフ（酒場は会話の間、歓声は絶え間ないうねり）
          const gate =
            modelName === "stadium_cheer"
              ? 0.45 + 0.55 * (0.5 + 0.5 * sylWave)
              : Math.pow(Math.max(0, sylWave * 0.72 + 0.35), 1.6);
          const instPitch = ag.basePitch * (1 + 0.08 * Math.sin(t * ag.syllableHz * 0.5 * tau + a));
          ag.phase += instPitch / sr;
          if (ag.phase >= 1) ag.phase -= Math.floor(ag.phase);

          if (i % updateStride === 0) {
            const vowelShift = 0.78 + 0.45 * (0.5 + 0.5 * Math.sin(t * ag.syllableHz * 0.5 * tau + ag.syllablePh * 1.3));
            ag.f1.setParams("bandpass", clamp(440 * vowelShift + (a % 3) * 85, 220, 1200), 4.6, 0, sr);
            ag.f2.setParams("bandpass", clamp(1280 * (1.4 - vowelShift * 0.45) + (a % 4) * 210, 720, 3200), 5.4, 0, sr);
          }

          // 簡易声門パルス＋気息ノイズ
          const glottal = Math.tanh((ag.phase < 0.55 ? ag.phase / 0.55 : 1 - (ag.phase - 0.55) / 0.45 - 0.4) * 2.4);
          const src = (glottal * (1 - ag.breathMix) + (a % 2 === 0 ? n1 : n2) * ag.breathMix * 1.4) * gate;
          const v = (ag.f1.processSample(src) * 1.15 + ag.f2.processSample(src) * 0.92) * ag.amp * 0.58;
          sumL += v * ag.panL;
          sumR += v * ag.panR;
        }
        // 群集全体の反響・気息フロア（スカスカ感を無くすリアル空間床）
        const bedLevel = modelName === "stadium_cheer" ? 0.85 : 0.52;
        sumL += roomBedBpL.processSample(n1) * bedLevel * density;
        sumR += roomBedBpR.processSample(n2) * bedLevel * density;
      } else if (modelName === "applause") {
        for (let a = 0; a < clapCount; a++) {
          const ag = clapAgents[a]!;
          if (i >= ag.nextIdx) {
            ag.age = 0;
            const jitter = 0.84 + eventRng.nextFloat() * 0.34;
            ag.nextIdx = i + Math.max(1200, Math.round((sr / ag.rateHz) * jitter));
          }
          if (ag.age < ag.tauSamp * 6) {
            const atk = ag.age < 6 ? ag.age / 6 : 1;
            const env = atk * Math.exp(-ag.age / ag.tauSamp);
            const raw = ag.bp.processSample(a % 2 === 0 ? n1 : n2) * env * ag.amp * 0.42;
            sumL += raw * ag.panL;
            sumR += raw * ag.panR;
            ag.age++;
          }
        }
      } else if (modelName === "marching_army") {
        const sp = (t * stepHz + (ctx.loop ? 0.5 : 0)) % 1;
        if (sp < prevStepPhase) {
          for (let b = 0; b < marchBoots; b++) {
            const jSamp = Math.round(bootJitterSec[b]! * sr * (0.75 + eventRng.nextFloat() * 0.5));
            bootDelay[b] = jSamp;
          }
        }
        prevStepPhase = sp;

        let thudL = 0;
        let thudR = 0;
        let gritL = 0;
        let gritR = 0;
        for (let b = 0; b < marchBoots; b++) {
          if (bootDelay[b]! === 0) {
            bootAge[b] = 0;
            bootDelay[b] = -1;
          } else if (bootDelay[b]! > 0) {
            bootDelay[b] = bootDelay[b]! - 1;
          }
          const age = bootAge[b]!;
          if (age < sr * 0.14) {
            const atk = age < 10 ? age / 10 : 1;
            const lowE = atk * Math.exp(-age / (sr * 0.024)) * bootWeight[b]!;
            const gritE = atk * Math.exp(-age / (sr * 0.036)) * bootWeight[b]!;
            thudL += n1 * lowE * bootPanL[b]!;
            thudR += n2 * lowE * bootPanR[b]!;
            gritL += n2 * gritE * bootPanL[b]!;
            gritR += n1 * gritE * bootPanR[b]!;
            bootAge[b] = age + 1;
          }
        }
        const scale = 0.55 / Math.sqrt(Math.max(1, marchBoots));
        // 遠景隊列の連続的な足音地鳴り・装備衣擦れベッドを重ねて隊列の実在感とループ継ぎ目安定を両立
        const ambBedL = roomBedBpL.processSample(n1) * 0.16 * density;
        const ambBedR = roomBedBpR.processSample(n2) * 0.16 * density;
        sumL = (marchLowBp.processSample(thudL) * 2.8 + marchGritBp.processSample(gritL) * 1.45 + marchClinkBp.processSample(gritL) * 0.52) * scale + ambBedL;
        sumR = (marchLowBp.processSample(thudR) * 2.8 + marchGritBp.processSample(gritR) * 1.45 + marchClinkBp.processSample(gritR) * 0.52) * scale + ambBedR;
      } else if (modelName === "insect_swarm") {
        let buzzL = 0;
        let buzzR = 0;
        for (let a = 0; a < swarmCount; a++) {
          const ag = swarmAgents[a]!;
          const fm = 1 + 0.12 * Math.sin(t * ag.modHz * tau + ag.modPh);
          const f = clamp(ag.baseHz * fm, 80, nyquist * 0.4);
          ag.phase += f / sr;
          if (ag.phase >= 1) ag.phase -= Math.floor(ag.phase);
          // 鋭い羽ばたきパルス波（蚊・蜂・甲虫群のリアルな倍音列）
          const wing = Math.tanh((ag.phase * 2 - 1) * 3.2) - Math.sin(ag.phase * tau) * 0.35;
          const distMod = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(t * ag.panHz * tau + ag.panPh));
          const [pL, pR] = panGains(Math.sin(t * ag.panHz * tau + ag.panPh * 1.3) * 0.9 * spread);
          const v = wing * distMod * ag.amp * 0.16;
          buzzL += v * pL;
          buzzR += v * pR;
        }
        sumL = buzzL * 0.55 + insectBpL.processSample(buzzL + n1 * 0.12) * 1.15;
        sumR = buzzR * 0.55 + insectBpR.processSample(buzzR + n2 * 0.12) * 1.15;
      } else {
        // flock_wings: 鳥群の空気を叩く羽ばたき群
        let fL = 0;
        let fR = 0;
        for (let a = 0; a < swarmCount; a++) {
          const ag = swarmAgents[a]!;
          const flap = Math.pow(0.5 + 0.5 * Math.sin(t * ag.baseHz * tau + ag.modPh), 3.6);
          const [pL, pR] = panGains(Math.sin(t * ag.panHz * tau + ag.panPh) * 0.88 * spread);
          const v = (a % 2 === 0 ? n1 : n2) * flap * ag.amp * 0.32;
          fL += v * pL;
          fR += v * pR;
        }
        sumL = wingLpL.processSample(fL) * 2.2 + fL * 0.25;
        sumR = wingLpR.processSample(fR) * 2.2 + fR * 0.25;
      }

      const startRamp = !ctx.loop && i < 16 ? i / 16 : 1;
      out.left[i] = dcL.processSample(Math.tanh(sumL * energy * 1.15)) * startRamp * g;
      out.right[i] = dcR.processSample(Math.tanh(sumR * energy * 1.15)) * startRamp * g;
    }

    if (ctx.loop && total >= ctx.numSamples * 3) {
      const nCycle = ctx.numSamples;
      const xfade = Math.min(Math.round(sr * 0.11), Math.floor(nCycle * 0.25));
      const dstStart = total - xfade;
      const srcStart = total - nCycle - xfade;
      const cycleStart = total - nCycle;
      if (xfade > 8 && srcStart >= 0) {
        for (let k = 0; k < xfade; k++) {
          const u = k / (xfade - 1);
          const wA = Math.cos(u * Math.PI * 0.5);
          const wB = Math.sin(u * Math.PI * 0.5);
          const di = dstStart + k;
          const si = srcStart + k;
          out.left[di] = out.left[di]! * wA + out.left[si]! * wB;
          out.right[di] = out.right[di]! * wA + out.right[si]! * wB;
        }
        const bridge = 16;
        const targetL = out.left[cycleStart]!;
        const targetR = out.right[cycleStart]!;
        for (let b = 0; b < bridge; b++) {
          const di = total - bridge + b;
          const u = (b + 1) / (bridge + 1);
          out.left[di] = out.left[di]! * (1 - u) + targetL * u;
          out.right[di] = out.right[di]! * (1 - u) + targetR * u;
        }
      }
    }

    return out;
  },
});
