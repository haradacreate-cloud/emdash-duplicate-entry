// Duplicate Entry — 実装スケッチ（下書き）
// 出典: workspace/goals/100/files/emdash-duplicate-entry-design.md §3.4
// 注意: このファイルは設計書のスケッチを写した下書きです。公式の雛形
//   `pnpm dlx @emdash-cms/plugin-cli init duplicate-entry` で生成した
//   プロジェクトに貼り、型定義 (`emdash/plugin`) と実機で確認しながら
//   仕上げる前提です。単体ではコンパイル確認していません。
//   未確認事項は設計書 §8 (U1〜U8) を参照してください。
import type { SandboxedPlugin } from "emdash/plugin";
import { z } from "zod";

// ---- 設定 ----
interface DuplicateSettings {
  titleSuffix: string;
  copyTaxonomies: boolean;
  copyMediaRefs: boolean;
  copyCustomFields: boolean;
}

async function readSettings(ctx: any): Promise<DuplicateSettings> {
  return {
    titleSuffix: (await ctx.settings.get("titleSuffix")) ?? "（コピー）",
    copyTaxonomies: (await ctx.settings.get("copyTaxonomies")) ?? true,
    copyMediaRefs: (await ctx.settings.get("copyMediaRefs")) ?? true,
    copyCustomFields: (await ctx.settings.get("copyCustomFields")) ?? true,
  };
}

// ---- 複製本体（導線A/B共通） ----
type DuplicateResult =
  | { ok: true; id: string; collection: string; locale?: string; warnings: string[] }
  | { ok: false; error: string };

async function duplicateEntry(
  ctx: any,
  collection: string,
  sourceId: string,
): Promise<DuplicateResult> {
  const settings = await readSettings(ctx);

  const source = await ctx.content.get(collection, sourceId);
  if (!source) return { ok: false, error: "Source entry not found (it may have been deleted)." };
  if (source.status === "scheduled") {
    return { ok: false, error: "Scheduled entries cannot be duplicated in this version." };
  }

  // data のディープコピー（値はJSON互換である前提）
  const data = structuredClone(source.data ?? {});

  if (!settings.copyCustomFields) {
    for (const key of Object.keys(data)) {
      if (!["title", "body", "excerpt"].includes(key)) delete data[key];
    }
  }
  if (!settings.copyMediaRefs) {
    // schema:read でメディア型フィールドを特定して除く
    // （フィールド型の表記は実装時に型で確認 — 設計書 §8-U4）
    const schema = await ctx.schema.getCollection(collection);
    for (const field of schema.fields ?? []) {
      if (field.type === "media") delete data[field.slug];
    }
  }
  if (typeof data.title === "string" && settings.titleSuffix) {
    data.title = data.title + settings.titleSuffix;
  }

  // slug は渡さない（自動生成に任せ、複製元との競合を避ける）
  const created = await ctx.content.create(collection, data, {
    locale: source.locale,
  });

  // 安全策: 作成直後に下書きであることを確認する（設計書 §8-U1）
  const check = await ctx.content.get(collection, created.id);
  if (check && check.status !== "draft") {
    return {
      ok: false,
      error: `Created entry is not a draft (status: ${check.status}). Please check it manually.`,
    };
  }

  // タクソノミー割当のコピー（失敗してもエントリー作成は取り消さない）
  const warnings: string[] = [];
  if (settings.copyTaxonomies) {
    const taxonomies = await ctx.taxonomies.getAll();
    for (const tax of taxonomies) {
      try {
        const terms = await ctx.taxonomies.getEntryTerms(collection, sourceId, tax.slug);
        if (terms.length > 0) {
          await ctx.taxonomies.addEntryTerms(
            collection, created.id, tax.slug, terms.map((t: any) => t.id),
          );
        }
      } catch {
        warnings.push(tax.slug);
      }
    }
  }

  return { ok: true, id: created.id, collection, locale: source.locale, warnings };
}

// ---- プラグイン定義 ----
// admin ルート（独立ページ /duplicate, /settings の Block Kit 応答）は
// 設計書 §2.2 / §3.4 の方針に沿ってここに追加する。
// 導線A（editor action）を先に実装し、実機確認するのが最短経路（設計書 §7）。
export const plugin: SandboxedPlugin = {
  routes: {
    "editor/duplicate": {
      permission: "content:create",
      handler: async (routeCtx: any, ctx: any) => {
        const entry = routeCtx.ui?.entry;
        if (!entry) return { toast: { type: "error", message: "No entry context." } };
        const result = await duplicateEntry(ctx, entry.collection, entry.id);
        if (!result.ok) return { toast: { type: "error", message: result.error } };
        return {
          toast: { type: "success", message: "Duplicated as a draft." },
          navigate: {
            target: { kind: "content", collection: result.collection, id: result.id, locale: result.locale },
          },
        };
      },
    },
    // admin: { handler: adminHandler }, // 導線B・設定ページ用。後で追加
  },
};

export default plugin;
