# Expressive Combat Suite (Wave 26 Showcase)

Wave 26（商業 SE 表現力強化スイート）の 5 つの柱を組み合わせた実践見本です。

## 収録ファイル

- `sword-swing.glb` — 決定的ビルド済み glTF 2.0 バイナリ（`weapon_tip` ボーンの振り抜き＋0.18s 衝撃停止＋姿勢回転）
- `motion-blade-slash.se.json` — `motion`（GLB 連動）× `mod.motion` × `space.radiation` × `spectral.texture` × `phys.object` × `direction.probes`
- `armor-debris-bounce.se.json` — `seq.exciter`（カスケード＋ヒーロー LOD）× `phys.object`（状態継続共有共鳴体・接触制振・摩耗）
- `ratchet-lock-surface.se.json` — `phys.surface`（3 層バンドリミテッド表面＋リズム逆設計歯列＋摩耗ディフェクト）× `phys.object` × `space.radiation`

## 実行例

```bash
# Audio Sheet（モーション同期レーン付き）と WAV を 3 本まとめて生成
segraph render examples/expressive-combat-suite/motion-blade-slash.se.json examples/expressive-combat-suite/armor-debris-bounce.se.json examples/expressive-combat-suite/ratchet-lock-surface.se.json --out out/combat --strict

# 演出意図の反実仮想プローブ＆パラメータ直交性診断（レベル整合 A/B WAV 書き出し付き）
segraph probe examples/expressive-combat-suite/motion-blade-slash.se.json --export-ab out/combat-ab --strict

# 目標リズム時刻列から表面歯列・走査軌跡を逆設計
segraph surface invert --times 0,150,280,390,530 --mode stalling_resistance --init out/inverted.se.json

# 実録 WAV から 24 バンド ERB テクスチャ統計 DNA を抽出
segraph analyze out/combat/motion-blade-slash/motion-blade-slash.wav --texture --out out/combat-tex

# 実録フォーリーの段階分解（Level 1/2/3）
segraph decompose out/combat/armor-debris-bounce/armor-debris-bounce.wav --init out/decomposed.se.json --out out/decomp
```
