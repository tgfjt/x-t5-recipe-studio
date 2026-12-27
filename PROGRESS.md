# 進み具合

再開するときは、このファイルを最初に読みます。

## 済んだこと

- サンプル写真20枚、現像エンジン、レシピの編集と管理、カメラ連携、日本語と英語の画面。
- 単体テスト（`pnpm test`）と、Chromiumで画面を操作するテスト（`node tests/walk.mjs`）。

## 次にすること

- 2名のレビューに通す（これまでの点数、指摘、直した内容は REVIEWS.md。3回目は技術が合格、デザインが不合格）。
- X-T5の実機での確認（NEEDS_HUMAN.md）。

## 動かし方

```sh
pnpm install
pnpm run dev --port 5199 --host 127.0.0.1
pnpm run check
pnpm test
node tests/walk.mjs [項目名]        # RAF=ファイル名 を付けると、RAFの読みこみも確かめる
```

`tests/walk.mjs` は、開発サーバーを先に起動して使います。`node tests/walk.mjs カメラ` のように、項目名の一部で絞れます。

## ファイルの場所

- `src/recipe/` レシピの型、JSON、リンク、付属レシピ、帯の並び
- `src/engine/` 現像（WebGL 2のシェーダーと色の表）
- `src/photo/` 写真とRAFの読みこみ
- `src/camera/` USBの通信、書きこみの制限、模擬カメラ
- `src/store/` 画面が使う状態と保存
- `src/ui/` 画面
- `src/text/` 日本語と英語の文言

## 既知の問題

README.mdの「弱み」とNEEDS_HUMAN.mdにまとめています。
