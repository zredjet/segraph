// イージング（14 種）と線形／対数補間（SPEC 3.3）。

import type { CurveMode, EaseName } from "./types";

export const EASE_NAMES: readonly EaseName[] = [
  "linear",
  "inQuad",
  "outQuad",
  "inOutQuad",
  "inCubic",
  "outCubic",
  "inOutCubic",
  "inExpo",
  "outExpo",
  "inBack",
  "outBack",
  "outElastic",
  "outBounce",
  "step",
];

const EASE_SET = new Set<string>(EASE_NAMES);

export function isEaseName(name: string): name is EaseName {
  return EASE_SET.has(name);
}

function bounceOut(x: number): number {
  const n1 = 7.5625;
  const d1 = 2.75;
  if (x < 1 / d1) return n1 * x * x;
  if (x < 2 / d1) {
    const t = x - 1.5 / d1;
    return n1 * t * t + 0.75;
  }
  if (x < 2.5 / d1) {
    const t = x - 2.25 / d1;
    return n1 * t * t + 0.9375;
  }
  const t = x - 2.625 / d1;
  return n1 * t * t + 0.984375;
}

export function applyEase(name: EaseName, rawU: number): number {
  const u = rawU <= 0 ? 0 : rawU >= 1 ? 1 : rawU;
  switch (name) {
    case "linear":
      return u;
    case "inQuad":
      return u * u;
    case "outQuad":
      return 1 - (1 - u) * (1 - u);
    case "inOutQuad":
      return u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
    case "inCubic":
      return u * u * u;
    case "outCubic":
      return 1 - Math.pow(1 - u, 3);
    case "inOutCubic":
      return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
    case "inExpo":
      return u === 0 ? 0 : Math.pow(2, 10 * u - 10);
    case "outExpo":
      return u === 1 ? 1 : 1 - Math.pow(2, -10 * u);
    case "inBack": {
      const c1 = 1.70158;
      const c3 = c1 + 1;
      return c3 * u * u * u - c1 * u * u;
    }
    case "outBack": {
      const c1 = 1.70158;
      const c3 = c1 + 1;
      return 1 + c3 * Math.pow(u - 1, 3) + c1 * Math.pow(u - 1, 2);
    }
    case "outElastic": {
      if (u === 0 || u === 1) return u;
      const c4 = (2 * Math.PI) / 3;
      return Math.pow(2, -10 * u) * Math.sin((u * 10 - 0.75) * c4) + 1;
    }
    case "outBounce":
      return bounceOut(u);
    case "step":
      return u >= 1 ? 1 : 0;
  }
}

export function interpolateValue(from: number, to: number, easedU: number, curve: CurveMode): number {
  if (curve === "exp") {
    return from * Math.pow(to / from, easedU);
  }
  return from + (to - from) * easedU;
}
