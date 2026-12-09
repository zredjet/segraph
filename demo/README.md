# segraph ミニデモゲーム（Phase 4 エンドツーエンド検証）

「AI が SE を作る → `segraph build` で LUFS 統一・OGG/WAV・型付きカタログを書き出す → ゲームで鳴る → 人間が GUI で直す → `--watch` で自動再書き出しされゲームに反映される」を一続きで試せる最小デモです。

## 動かし方

```sh
# 1. 一括ビルド（カテゴリ別 LUFS 統一 + バリエーション量産 + OGG/WAV + TypeScript カタログ生成）
pnpm segraph build demo/segraph.config.json

# 2. 自動再書き出しを常駐させる（別ターミナルで GUI エディタを開く）
pnpm segraph build demo/segraph.config.json --watch
pnpm segraph editor demo/se/

# 3. 単一 HTML サウンドボードで確認（サーバー不要）
pnpm segraph preview demo/se --out demo/soundboard.html

# 4. ミニアクションデモをローカルサーバーで開いてプレイ
python3 -m http.server 8090 --directory demo
# ブラウザで http://127.0.0.1:8090 を開く（GUI で音を直したら [R] 再読込 で即反映）
```
