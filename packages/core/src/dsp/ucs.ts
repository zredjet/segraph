// Universal Category System (UCS v8.x 準拠) の分類・命名ヘルパー（純粋 TypeScript・外部依存ゼロ）。
// 商業ゲーム SE 納品および Soundminer / BaseHead / Soundly / REAPER 互換の命名とメタデータ生成を担う。

export interface UcsCategoryDef {
  readonly catId: string;
  readonly category: string;
  readonly subcategory: string;
  readonly keywords: readonly string[];
}

export const UCS_CATALOG: readonly UcsCategoryDef[] = [
  { catId: "WEAPSwrd", category: "WEAPONS", subcategory: "SWORD", keywords: ["sword", "blade", "slash", "parry", "katana", "dagger", "剣", "斬", "刃", "鍔"] },
  { catId: "WEAPGun", category: "WEAPONS", subcategory: "GUN", keywords: ["gun", "rifle", "pistol", "shot", "bullet", "ballistic", "firearm", "銃", "発砲", "弾"] },
  { catId: "WEAPBow", category: "WEAPONS", subcategory: "BOW", keywords: ["bow", "arrow", "crossbow", "弓", "矢"] },
  { catId: "WEAPBlnt", category: "WEAPONS", subcategory: "BLUNT", keywords: ["axe", "hammer", "mace", "club", "blunt", "斧", "槌", "棍"] },
  { catId: "EXPLDsgn", category: "EXPLOSIONS", subcategory: "DESIGNED", keywords: ["explosion", "blast", "detonate", "boom", "bomb", "爆発", "炸裂", "爆風"] },
  { catId: "FOLEYFoot", category: "FOLEY", subcategory: "FOOTSTEPS", keywords: ["footstep", "step", "walk", "run", "gravel", "snow", "leaf", "足音", "歩", "砂利"] },
  { catId: "FOLEYClth", category: "FOLEY", subcategory: "CLOTH", keywords: ["cloth", "fabric", "cape", "rustle", "布", "衣擦れ"] },
  { catId: "FOLEYProp", category: "FOLEY", subcategory: "PROP", keywords: ["card", "deck", "foil", "pack", "paper", "shuffle", "カード", "山札", "パック", "包装"] },
  { catId: "METLImpt", category: "METAL", subcategory: "IMPACT", keywords: ["metal", "iron", "steel", "armor", "anvil", "chain", "rattle", "金属", "鉄", "鋼", "鎧"] },
  { catId: "WOODImpt", category: "WOOD", subcategory: "IMPACT", keywords: ["wood", "crate", "plank", "timber", "stick", "木", "木箱"] },
  { catId: "ROCKImpt", category: "ROCK", subcategory: "IMPACT", keywords: ["rock", "stone", "boulder", "debris", "rubble", "collapse", "岩", "石", "瓦礫", "崩落"] },
  { catId: "GLASBrk", category: "GLASS", subcategory: "BREAK", keywords: ["glass", "ice", "crystal", "shatter", "crack", "ceramic", "ガラス", "氷", "結晶", "破砕", "陶"] },
  { catId: "MAGCElem", category: "MAGIC", subcategory: "ELEMENTAL", keywords: ["magic", "spell", "cast", "charge", "heal", "mana", "aura", "魔法", "詠唱", "回復", "魔力"] },
  { catId: "MAGCBeam", category: "MAGIC", subcategory: "BEAM", keywords: ["beam", "laser", "ray", "plasma", "ビーム", "レーザー", "光線"] },
  { catId: "SCIFTech", category: "SCI-FI", subcategory: "TECHNOLOGY", keywords: ["scifi", "sci-fi", "cyber", "synth", "glitch", "warp", "holo", "SF", "サイバー"] },
  { catId: "UIButton", category: "USER INTERFACE", subcategory: "BUTTON", keywords: ["ui", "click", "button", "select", "confirm", "cancel", "cursor", "menu", "決定", "キャンセル", "カーソル"] },
  { catId: "UIBeep", category: "USER INTERFACE", subcategory: "BEEP", keywords: ["beep", "ping", "alert", "error", "notify", "chime", "coin", "pickup", "通知", "エラー", "警告", "コイン", "ピン"] },
  { catId: "AMBIWind", category: "AMBIENCE", subcategory: "WIND", keywords: ["wind", "storm", "blizzard", "gale", "breeze", "風", "暴風", "吹雪"] },
  { catId: "AMBIRain", category: "AMBIENCE", subcategory: "RAIN", keywords: ["rain", "drizzle", "downpour", "thunder", "雨", "豪雨", "雷"] },
  { catId: "AMBINat", category: "AMBIENCE", subcategory: "NATURE", keywords: ["forest", "bird", "fauna", "cricket", "cicada", "frog", "owl", "森", "鳥", "自然", "虫"] },
  { catId: "AMBICrwd", category: "AMBIENCE", subcategory: "CROWD", keywords: ["crowd", "tavern", "cheer", "applause", "chatter", "群衆", "酒場", "歓声"] },
  { catId: "WATRSurf", category: "WATER", subcategory: "SURF", keywords: ["water", "ocean", "surf", "wave", "stream", "waterfall", "bubble", "splash", "水", "波", "海", "渓流", "滝", "泡"] },
  { catId: "FIREGnr", category: "FIRE", subcategory: "GENERAL", keywords: ["fire", "flame", "campfire", "torch", "burn", "ember", "炎", "火", "焚き火", "燃焼"] },
  { catId: "CREARoar", category: "CREATURES", subcategory: "ROAR", keywords: ["creature", "monster", "roar", "growl", "vocal", "beast", "dragon", "怪獣", "咆哮", "モンスター"] },
  { catId: "HORRStng", category: "HORROR", subcategory: "STINGER", keywords: ["horror", "waterphone", "eerie", "sting", "dread", "ホラー", "水琴", "不気味"] },
  { catId: "MACHMchn", category: "MACHINES", subcategory: "MECHANISM", keywords: ["mech", "machine", "motor", "engine", "hydraulic", "pneumatic", "servo", "gear", "robot", "機械", "油圧", "空圧", "ロボ", "歯車"] },
  { catId: "DOORWood", category: "DOORS", subcategory: "WOOD", keywords: ["door", "latch", "creak", "gate", "扉", "ドア"] },
  { catId: "WHSHAir", category: "WHOOSHES", subcategory: "AIR", keywords: ["whoosh", "swoosh", "swing", "dodge", "evade", "風切り", "回避", "スイング"] },
  { catId: "RETRO8bt", category: "GAMES", subcategory: "RETRO", keywords: ["retro", "chiptune", "8bit", "8-bit", "nes", "gb", "レトロ", "チップチューン"] },
  { catId: "VOICProc", category: "VOICES", subcategory: "PROCESSED", keywords: ["voice", "radio", "comms", "walkie", "speech", "ボイス", "無線"] },
  { catId: "DSGNImpt", category: "DESIGNED", subcategory: "IMPACT", keywords: ["impact", "hit", "punch", "strike", "smash", "thud", "衝撃", "打撃", "ヒット"] },
  { catId: "DSGNMisc", category: "DESIGNED", subcategory: "MISCELLANEOUS", keywords: [] },
];

export const UCS_MAP: ReadonlyMap<string, UcsCategoryDef> = new Map(UCS_CATALOG.map((c) => [c.catId, c]));

export function getUcsCategory(catId: string): UcsCategoryDef | undefined {
  return UCS_MAP.get(catId);
}

function tokenizeAscii(raw: string): Set<string> {
  const matches = raw
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .match(/[a-z0-9]+/g);
  return new Set(matches ?? []);
}

function keywordMatches(raw: string, tokens: ReadonlySet<string>, kw: string): boolean {
  const lower = kw.toLowerCase();
  if (/^[a-z0-9]+$/.test(lower)) {
    return tokens.has(lower);
  }
  return raw.toLowerCase().includes(lower);
}

/** ファイル名・カテゴリ・説明文から最適な UCS カテゴリを決定的に推定する。 */
export function inferUcsCategory(stem: string, category?: string, description?: string): UcsCategoryDef {
  const haystack = `${stem} ${category ?? ""} ${description ?? ""}`;
  const stemTokens = tokenizeAscii(stem);
  const hayTokens = tokenizeAscii(haystack);
  let best: UcsCategoryDef | null = null;
  let bestScore = 0;

  for (const def of UCS_CATALOG) {
    if (def.keywords.length === 0) continue;
    let score = 0;
    for (const kw of def.keywords) {
      if (keywordMatches(haystack, hayTokens, kw)) {
        // stem に直接含まれるキーワードをより重視する
        score += keywordMatches(stem, stemTokens, kw) ? 3 : 1;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      best = def;
    }
  }

  if (best) return best;
  const catLower = (category ?? "").toLowerCase();
  if (catLower === "ui") return UCS_MAP.get("UIButton")!;
  if (catLower === "explosion") return UCS_MAP.get("EXPLDsgn")!;
  if (catLower === "ambience" || catLower === "loop") return UCS_MAP.get("AMBIWind")!;
  if (catLower === "combat") return UCS_MAP.get("DSGNImpt")!;
  return UCS_MAP.get("DSGNMisc")!;
}

export interface UcsFilenameOptions {
  readonly catId: string;
  readonly fxName: string;
  readonly creatorId?: string;
  readonly sourceId?: string;
  readonly variant?: string;
  /** バリエーション番号（1 始まり、複数生成時に末尾へ付加）。 */
  readonly index?: number;
  /** 拡張子（既定 `".wav"`）。空文字なら拡張子なし。 */
  readonly ext?: string;
}

function sanitizeUcsToken(raw: string, fallback: string, allowSpaces = false): string {
  const cleaned = allowSpaces
    ? raw
        .replace(/[^a-zA-Z0-9 -]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
    : raw
        .replace(/[^a-zA-Z0-9-]+/g, "")
        .trim();
  return cleaned.length > 0 ? cleaned : fallback;
}

function toTitleCaseAscii(raw: string): string {
  const parts = raw
    .replace(/[_-]+/g, " ")
    .replace(/[^a-zA-Z0-9 ]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((p) => p.length > 0);
  if (parts.length === 0) return "Sound";
  return parts.map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(" ");
}

/**
 * UCS 8.x 命名規約 `CatID_FXName_CreatorID_SourceID` に準拠した決定論的ファイル名を生成する。
 * 例: `WEAPSwrd_Iron Sword Heavy_SEGR_Combat01.wav`
 */
export function formatUcsFilename(opts: UcsFilenameOptions): string {
  const catId = sanitizeUcsToken(opts.catId, "DSGNMisc", false);
  const fxBase = sanitizeUcsToken(toTitleCaseAscii(opts.fxName), "Sound", true);
  let fxName: string;
  if (opts.variant) {
    const varToken = sanitizeUcsToken(toTitleCaseAscii(opts.variant), "Var", true).slice(0, 24);
    const maxBase = Math.max(8, 64 - varToken.length - 1);
    fxName = `${fxBase.slice(0, maxBase).trim()} ${varToken}`.trim();
  } else {
    fxName = fxBase.slice(0, 64).trim();
  }
  const creatorId = sanitizeUcsToken(opts.creatorId ?? "SEGR", "SEGR", false).toUpperCase().slice(0, 12);
  const rawSource = opts.sourceId ?? "Segraph";
  const idxSuffix = opts.index !== undefined ? String(opts.index).padStart(2, "0") : "";
  const sourceId = `${sanitizeUcsToken(rawSource, "Segraph", false).slice(0, 20)}${idxSuffix}`;
  const ext = opts.ext === undefined ? ".wav" : opts.ext;
  return `${catId}_${fxName}_${creatorId}_${sourceId}${ext}`;
}

export interface UcsFilenameValidation {
  readonly valid: boolean;
  readonly catId?: string;
  readonly fxName?: string;
  readonly creatorId?: string;
  readonly sourceId?: string;
  readonly reason?: string;
}

/** UCS 基本構造（4 区切り `CatID_FXName_CreatorID_SourceID`）を検証する。 */
export function validateUcsFilename(filename: string): UcsFilenameValidation {
  const base = filename.replace(/\.[^._]+$/, "");
  const parts = base.split("_");
  if (parts.length < 4) {
    return { valid: false, reason: `UCS 形式（CatID_FXName_CreatorID_SourceID）の 4 要素が不足しています（${parts.length} 要素）。` };
  }
  const [catId, fxName, creatorId, sourceId] = parts;
  if (!catId || !/^[A-Z0-9]{2,}[A-Za-z0-9]*$/.test(catId)) {
    return { valid: false, reason: `CatID "${catId ?? ""}" の形式が不正です。` };
  }
  if (!fxName || fxName.trim().length === 0) {
    return { valid: false, reason: "FXName が空です。" };
  }
  if (!creatorId || creatorId.trim().length === 0) {
    return { valid: false, reason: "CreatorID が空です。" };
  }
  if (!sourceId || sourceId.trim().length === 0) {
    return { valid: false, reason: "SourceID が空です。" };
  }
  return { valid: true, catId, fxName, creatorId, sourceId };
}
