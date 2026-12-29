# 進み具合

再開するときは、このファイルを最初に読みます。

## 済んだこと

- サンプル写真20枚、現像エンジン、レシピの編集と管理、カメラ連携、日本語と英語の画面。
- 2026年12月28日の作り直し（名前、文言、画面）。理由は [DECISIONS.md](DECISIONS.md) にあります。
- 単体テスト（`pnpm test`）と、Chromiumで画面を操作するテスト（`node tests/walk.mjs`）。

## 次にすること

- 審査は合格していません。最後の採点は、デザインが全項目4点、技術は「データ保護」と「異常系・障害復旧」が3点、ほかの7項目が4点でした。3点の原因は直しましたが、直したあとの採点はしていません。確かめる範囲は [docs/scope.md](docs/scope.md)、結果は [REVIEWS.md](REVIEWS.md) にあります。
- X-T5の実機での確認（NEEDS_HUMAN.md）。

## 動かし方

```sh
pnpm install
pnpm run dev --port 5199 --host 127.0.0.1
pnpm run check
pnpm test
node tests/walk.mjs [項目名]        # RAF=ファイル名 を付けると、実際のRAFでも確かめる
```

`tests/walk.mjs` は、開発サーバーを先に起動して使います。`pnpm run walk` なら、サーバーの起動も含めてすべて実行します。GitHubでは、PRを作ったときと公開する前に実行されます。`node tests/walk.mjs カメラ` のように、項目名の一部で絞れます。

## ファイルの場所

- `src/recipe/` レシピの型、JSON、リンク、付属レシピ、設定ごとの値
- `src/engine/` 現像（WebGL 2のシェーダーと色の表）
- `src/photo/` 写真とRAFの読み込み
- `src/camera/` USBの通信、書き込みの制限、練習用カメラ
- `src/store/` 画面が使う状態と保存
- `src/ui/` 画面
- `src/text/` 日本語と英語の文言

## 既知の問題

README.mdの「弱み」とNEEDS_HUMAN.mdにまとめています。
