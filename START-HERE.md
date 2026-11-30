# Duplicate Entry — 雛形の下書きから実装へ

作成日：2026-11-30。設計書 `emdash-duplicate-entry-design.md`（§3.1 マニフェスト案、§3.4 スケッチ、§6 チェックリスト、§7 最短経路）をもとに作った下書きです。公式の雛形生成コマンドの代わりではなく、そこへ貼るための材料です。

## 入っているもの

- `emdash-plugin.jsonc` — 設計書 §3.1 のマニフェスト案そのまま。`security.email` は `aid.side.contact@gmail.com` で確定済み（2026-11-30）。
- `src/plugin.ts` — 複製ロジックと導線A（editor action）のスケッチ。admin ルート（導線B・設定ページ）は未実装で、後で追加します。
- `package.json` — version 0.1.0 の最小スタブ。雛形生成時に出る正式なものに置き換えてください。
- `README.md` — レジストリ掲載文の元になる使い方の草稿。

## 決定済みの2点（2026-11-30）

1. **security連絡先メール**：`aid.side.contact@gmail.com` に決定し、マニフェストへ反映済み。後から変更可（変更は次の公開バージョンから反映）。
2. **公開リポジトリ**：`https://github.com/haradacreate-cloud/emdash-duplicate-entry` に決定。リポジトリは2026-11-30にユーザーが作成済み（公開・空）。※リポジトリ名は2026-11-30にユーザーへ伝えた `emdash-duplicate-entry` に合わせた（雛形作成時の `duplicate-entry` から修正）。

## 次の手順（設計書 §7 の最短経路）

1. `pnpm dlx @emdash-cms/plugin-cli init duplicate-entry` で雛形作成（publisher は DID `did:plc:uia4nd7piwpl3uqczxxbio3f`）
2. この下書きのマニフェストと `src/plugin.ts` を雛形に反映し、2点の決定を埋める
3. `pnpm run validate` を通す（アイコン名・editorActions のスキーマ確認を含む）
4. 導線Aを実機で確認（ここまでが「公開の流れを掴む」最短ライン）
5. 導線B（独立ページ）と設定ページを追加 → バンドル → 公開（設計書 §6）

## 検証済みのこと・未検証のこと

- 検証済み：マニフェストのJSONC構文（コメント除去後にJSONとして読めることを確認）。GitHubアカウント `haradacreate-cloud` の存在。
- 未検証：TypeScriptのコンパイル（`emdash/plugin` の型定義は雛形生成後に確認）、`emdash-plugin validate`、実機での動作。`pnpm` はこの環境に未導入のため、雛形生成コマンド自体は実行していません。
- 別途、公開の前にBluesky（@aid-side.com）のメールアドレス確認が必要です（設計書 §6）。
