import type { PluginContext, SandboxedPlugin } from "emdash/plugin";
import type {
	Block,
	BlockInteraction,
	BlockResponse,
	ContentEditorActionResponse,
} from "@emdash-cms/blocks/server";
import { blocks, elements } from "@emdash-cms/blocks/server";

/**
 * Duplicate Entry — duplicate any entry as a draft.
 *
 * Two entry points:
 * - editor action (`editor/duplicate` route, declared in admin.editorActions)
 * - admin pages (`admin` route): /duplicate (pick an entry) and /settings
 *
 * The plugin never declares `content:publish`, so a duplicate can only ever
 * be created as a draft.
 */

// ---------------------------------------------------------------------------
// Localisation (manifest labels are static; route responses follow the
// host-attested admin locale from routeCtx.ui)
// ---------------------------------------------------------------------------

const MESSAGES = {
	en: {
		noPermission: "The permissions this plugin needs have not been approved.",
		notFound: "Source entry not found (it may have been deleted).",
		scheduled: "Scheduled entries cannot be duplicated in this version.",
		notDraft: (status: string) =>
			`The created entry is not a draft (status: ${status}). Please check it manually.`,
		duplicated: "Duplicated as a draft.",
		taxonomyWarning: (names: string) =>
			`Some taxonomy assignments could not be copied: ${names}.`,
		pageTitle: "Duplicate Entry",
		pageIntro:
			"Pick a collection, then duplicate an entry from its list. Duplicates are always created as drafts.",
		collectionLabel: "Collection",
		showEntries: "Show entries",
		entriesTitle: (label: string) => `Entries in ${label}`,
		entriesNote: "Showing up to 50 entries, newest first. Scheduled entries are not listed.",
		colTitle: "Title",
		colStatus: "Status",
		colUpdated: "Updated",
		colAction: "Action",
		duplicateButton: "Duplicate",
		emptyList: "No entries to duplicate.",
		openDraft: "Open the new draft",
		resultOk: (title: string) => `Duplicated “${title}” as a draft.`,
		settingsTitle: "Duplicate Entry Settings",
		suffixLabel: "Title suffix",
		suffixPlaceholder: " (copy)",
		copyTaxonomiesLabel: "Copy taxonomy assignments",
		copyMediaLabel: "Include media fields (references)",
		copyCustomLabel: "Include custom fields",
		saveSettings: "Save settings",
		settingsSaved: "Settings saved.",
		errorTitle: "Something went wrong",
	},
	ja: {
		noPermission: "このプラグインに必要な権限が承認されていません。",
		notFound: "複製元が見つかりません（削除された可能性があります）。",
		scheduled: "予約投稿はこのバージョンでは複製できません。",
		notDraft: (status: string) =>
			`作成されたエントリーが下書きではありません（ステータス: ${status}）。手動で確認してください。`,
		duplicated: "下書きとして複製しました。",
		taxonomyWarning: (names: string) => `一部のタクソノミー割当をコピーできませんでした: ${names}。`,
		pageTitle: "Duplicate Entry（記事複製）",
		pageIntro:
			"コレクションを選ぶとエントリー一覧を表示します。複製先は常に下書きとして作成されます。",
		collectionLabel: "コレクション",
		showEntries: "一覧を表示",
		entriesTitle: (label: string) => `「${label}」のエントリー`,
		entriesNote: "新しい順に最大50件を表示します。予約投稿は一覧に出ません。",
		colTitle: "タイトル",
		colStatus: "ステータス",
		colUpdated: "更新日時",
		colAction: "操作",
		duplicateButton: "複製",
		emptyList: "複製できるエントリーがありません。",
		openDraft: "複製先の下書きを開く",
		resultOk: (title: string) => `「${title}」を下書きとして複製しました。`,
		settingsTitle: "Duplicate Entry 設定",
		suffixLabel: "タイトルの接尾辞",
		suffixPlaceholder: "（コピー）",
		copyTaxonomiesLabel: "タクソノミー割当をコピーする",
		copyMediaLabel: "メディアフィールド（参照）を含める",
		copyCustomLabel: "カスタムフィールドを含める",
		saveSettings: "設定を保存",
		settingsSaved: "設定を保存しました。",
		errorTitle: "エラーが発生しました",
	},
};

type Messages = (typeof MESSAGES)["en"];

function messagesFor(locale: string | undefined): Messages {
	return locale?.toLowerCase().startsWith("ja") ? MESSAGES.ja : MESSAGES.en;
}

// ---------------------------------------------------------------------------
// Settings (ctx.settings, plugin-scoped, no capability required)
// ---------------------------------------------------------------------------

interface DuplicateSettings {
	titleSuffix: string;
	copyTaxonomies: boolean;
	copyMediaRefs: boolean;
	copyCustomFields: boolean;
}

const DEFAULT_SETTINGS: DuplicateSettings = {
	titleSuffix: "（コピー）",
	copyTaxonomies: true,
	copyMediaRefs: true,
	copyCustomFields: true,
};

async function readSettings(ctx: PluginContext): Promise<DuplicateSettings> {
	const [titleSuffix, copyTaxonomies, copyMediaRefs, copyCustomFields] = await Promise.all([
		ctx.settings.get<string>("titleSuffix"),
		ctx.settings.get<boolean>("copyTaxonomies"),
		ctx.settings.get<boolean>("copyMediaRefs"),
		ctx.settings.get<boolean>("copyCustomFields"),
	]);
	return {
		titleSuffix: titleSuffix ?? DEFAULT_SETTINGS.titleSuffix,
		copyTaxonomies: copyTaxonomies ?? DEFAULT_SETTINGS.copyTaxonomies,
		copyMediaRefs: copyMediaRefs ?? DEFAULT_SETTINGS.copyMediaRefs,
		copyCustomFields: copyCustomFields ?? DEFAULT_SETTINGS.copyCustomFields,
	};
}

// ---------------------------------------------------------------------------
// Duplication core (shared by the editor action and the admin page)
// ---------------------------------------------------------------------------

type DuplicateResult =
	| {
			ok: true;
			id: string;
			collection: string;
			locale: string | null;
			title: string;
			warnings: string[];
	  }
	| { ok: false; error: string };

/** Field types whose values are media references (see FieldType in emdash). */
const MEDIA_FIELD_TYPES = new Set(["image", "file"]);

async function duplicateEntry(
	ctx: PluginContext,
	collection: string,
	sourceId: string,
	msg: Messages,
): Promise<DuplicateResult> {
	if (!ctx.content?.create || !ctx.content.get) {
		return { ok: false, error: msg.noPermission };
	}
	const settings = await readSettings(ctx);

	const source = await ctx.content.get(collection, sourceId);
	if (!source) return { ok: false, error: msg.notFound };
	if (source.status === "scheduled") return { ok: false, error: msg.scheduled };

	// Schema drives the title field, the media-field filter and the
	// conventional-field fallback. schema:read is declared, but stay
	// defensive if the access object is unavailable.
	const schema = ctx.schema ? await ctx.schema.getCollection(collection) : null;
	const titleField = schema?.titleField ?? "title";

	const data: Record<string, unknown> = structuredClone(source.data ?? {});

	if (!settings.copyCustomFields) {
		const keep = new Set([titleField, "title", "body", "excerpt"]);
		for (const key of Object.keys(data)) {
			if (!keep.has(key)) delete data[key];
		}
	}
	if (!settings.copyMediaRefs && schema) {
		for (const field of schema.fields) {
			if (MEDIA_FIELD_TYPES.has(field.type)) delete data[field.slug];
		}
	}
	if (settings.titleSuffix && typeof data[titleField] === "string") {
		data[titleField] = (data[titleField] as string) + settings.titleSuffix;
	}

	// No slug is passed: the host generates one, so it can never collide
	// with the source. No status can be passed either — creation always
	// produces a draft, and this plugin holds no publish capability.
	const input: Record<string, unknown> = { ...data };
	if (source.seo !== undefined) input.seo = { ...source.seo };
	const created = await ctx.content.create(collection, input, {
		locale: source.locale ?? undefined,
	});

	// Safety net: verify the new entry really is a draft before reporting
	// success.
	const check = await ctx.content.get(collection, created.id);
	if (check && check.status !== "draft") {
		return { ok: false, error: msg.notDraft(check.status) };
	}

	const warnings: string[] = [];
	if (settings.copyTaxonomies && ctx.taxonomies?.addEntryTerms) {
		const taxonomies = await ctx.taxonomies.getAll(
			source.locale ? { locale: source.locale } : undefined,
		);
		for (const tax of taxonomies) {
			if (tax.collections.length > 0 && !tax.collections.includes(collection)) continue;
			try {
				const terms = await ctx.taxonomies.getEntryTerms(collection, sourceId, {
					taxonomy: tax.name,
					...(source.locale ? { locale: source.locale } : {}),
				});
				if (terms.length > 0) {
					await ctx.taxonomies.addEntryTerms(
						collection,
						created.id,
						tax.name,
						terms.map((t) => t.id),
					);
				}
			} catch {
				warnings.push(tax.name);
			}
		}
	}

	const title =
		typeof data[titleField] === "string" ? (data[titleField] as string) : (source.slug ?? created.id);
	return { ok: true, id: created.id, collection, locale: source.locale, title, warnings };
}

function successToast(result: Extract<DuplicateResult, { ok: true }>, msg: Messages) {
	const warning =
		result.warnings.length > 0 ? ` ${msg.taxonomyWarning(result.warnings.join(", "))}` : "";
	return { type: "success" as const, message: `${msg.duplicated}${warning}` };
}

// ---------------------------------------------------------------------------
// Admin pages (Block Kit)
// ---------------------------------------------------------------------------

const PAGE_DUPLICATE = "/duplicate";
const PAGE_SETTINGS = "/settings";
const LIST_LIMIT = 50;
const KV_LAST_COLLECTION = "state:lastListCollection";

async function collectionFormPage(ctx: PluginContext, msg: Messages): Promise<Block[]> {
	const out: Block[] = [blocks.header(msg.pageTitle), blocks.context(msg.pageIntro)];
	if (!ctx.schema) {
		out.push(blocks.banner({ variant: "error", title: msg.errorTitle, description: msg.noPermission }));
		return out;
	}
	const collections = await ctx.schema.listCollections();
	out.push(
		blocks.form({
			fields: [
				elements.select(
					"collection",
					msg.collectionLabel,
					collections.map((c) => ({ label: `${c.label} (${c.slug})`, value: c.slug })),
				),
			],
			submit: { label: msg.showEntries, actionId: "select_collection" },
		}),
	);
	return out;
}

async function entryListPage(
	ctx: PluginContext,
	msg: Messages,
	collection: string,
	cursor?: string,
	notice?: Block[],
): Promise<Block[]> {
	if (!ctx.content?.list || !ctx.schema) {
		return [
			blocks.header(msg.pageTitle),
			blocks.banner({ variant: "error", title: msg.errorTitle, description: msg.noPermission }),
		];
	}
	const schema = await ctx.schema.getCollection(collection);
	const titleField = schema?.titleField ?? "title";
	const result = await ctx.content.list(collection, {
		limit: LIST_LIMIT,
		...(cursor ? { cursor } : {}),
	});
	await ctx.kv.set(KV_LAST_COLLECTION, collection);

	// Scheduled entries are out of scope for v1 and never listed.
	const visible = result.items.filter((item) => item.status !== "scheduled");
	const rows = visible.map((item) => {
		const rawTitle = item.data?.[titleField];
		return {
			title: typeof rawTitle === "string" && rawTitle ? rawTitle : (item.slug ?? item.id),
			status: item.status,
			updated: item.updatedAt,
			action: elements.button("duplicate_entry", msg.duplicateButton, {
				value: { collection, entryId: item.id },
			}),
		};
	});

	const out: Block[] = [
		...(notice ?? []),
		blocks.header(msg.entriesTitle(schema?.label ?? collection)),
		blocks.context(msg.entriesNote),
		blocks.table({
			columns: [
				{ key: "title", label: msg.colTitle },
				{ key: "status", label: msg.colStatus, format: "badge" },
				{ key: "updated", label: msg.colUpdated },
				{ key: "action", label: msg.colAction, format: "element" },
			],
			rows,
			pageActionId: "list_page",
			...(result.hasMore && result.cursor ? { nextCursor: result.cursor } : {}),
			emptyText: msg.emptyList,
		}),
	];
	return out;
}

async function settingsPage(ctx: PluginContext, msg: Messages): Promise<Block[]> {
	const settings = await readSettings(ctx);
	return [
		blocks.header(msg.settingsTitle),
		blocks.form({
			fields: [
				elements.textInput("titleSuffix", msg.suffixLabel, {
					initialValue: settings.titleSuffix,
					placeholder: msg.suffixPlaceholder,
				}),
				elements.toggle("copyTaxonomies", msg.copyTaxonomiesLabel, {
					initialValue: settings.copyTaxonomies,
				}),
				elements.toggle("copyMediaRefs", msg.copyMediaLabel, {
					initialValue: settings.copyMediaRefs,
				}),
				elements.toggle("copyCustomFields", msg.copyCustomLabel, {
					initialValue: settings.copyCustomFields,
				}),
			],
			submit: { label: msg.saveSettings, actionId: "save_settings" },
		}),
	];
}

function errorPage(msg: Messages, error: unknown): BlockResponse {
	const description = error instanceof Error ? error.message : String(error);
	return {
		blocks: [blocks.banner({ variant: "error", title: msg.errorTitle, description })],
		toast: { type: "error", message: description },
	};
}

async function adminHandler(routeCtx: { input: unknown; ui?: { locale?: string } }, ctx: PluginContext): Promise<BlockResponse> {
	const msg = messagesFor(routeCtx.ui?.locale);
	const interaction = (routeCtx.input ?? { type: "page_load", page: PAGE_DUPLICATE }) as BlockInteraction;
	try {
		if (interaction.type === "page_load") {
			return {
				blocks:
					interaction.page === PAGE_SETTINGS
						? await settingsPage(ctx, msg)
						: await collectionFormPage(ctx, msg),
			};
		}

		if (interaction.type === "form_submit") {
			if (interaction.action_id === "select_collection") {
				const collection = interaction.values.collection;
				if (typeof collection !== "string" || !collection) {
					return { blocks: await collectionFormPage(ctx, msg) };
				}
				return { blocks: await entryListPage(ctx, msg, collection) };
			}
			if (interaction.action_id === "save_settings") {
				const values = interaction.values;
				await ctx.settings.set(
					"titleSuffix",
					typeof values.titleSuffix === "string" ? values.titleSuffix : DEFAULT_SETTINGS.titleSuffix,
				);
				await ctx.settings.set("copyTaxonomies", values.copyTaxonomies === true);
				await ctx.settings.set("copyMediaRefs", values.copyMediaRefs === true);
				await ctx.settings.set("copyCustomFields", values.copyCustomFields === true);
				return {
					blocks: await settingsPage(ctx, msg),
					toast: { type: "success", message: msg.settingsSaved },
				};
			}
		}

		if (interaction.type === "block_action") {
			if (interaction.action_id === "duplicate_entry") {
				const value = interaction.value as { collection?: unknown; entryId?: unknown } | undefined;
				if (typeof value?.collection === "string" && typeof value?.entryId === "string") {
					const result = await duplicateEntry(ctx, value.collection, value.entryId, msg);
					if (!result.ok) {
						return {
							blocks: await entryListPage(ctx, msg, value.collection, undefined, [
								blocks.banner({ variant: "error", title: msg.errorTitle, description: result.error }),
							]),
							toast: { type: "error", message: result.error },
						};
					}
					const notice: Block[] = [
						blocks.banner({ variant: "default", title: msg.resultOk(result.title) }),
						blocks.actions([
							elements.link(msg.openDraft, {
								kind: "content",
								collection: result.collection,
								id: result.id,
								...(result.locale ? { locale: result.locale } : {}),
							}),
						]),
					];
					return {
						blocks: await entryListPage(ctx, msg, value.collection, undefined, notice),
						toast: successToast(result, msg),
					};
				}
			}
			if (interaction.action_id === "list_page") {
				// Pagination: the host passes the next cursor as the action
				// value; the collection comes from the last rendered list.
				const cursor = typeof interaction.value === "string" ? interaction.value : undefined;
				const collection = await ctx.kv.get<string>(KV_LAST_COLLECTION);
				if (collection) {
					return { blocks: await entryListPage(ctx, msg, collection, cursor) };
				}
				return { blocks: await collectionFormPage(ctx, msg) };
			}
		}

		// Fall back to the page the interaction originated from.
		return {
			blocks:
				interaction.page === PAGE_SETTINGS
					? await settingsPage(ctx, msg)
					: await collectionFormPage(ctx, msg),
		};
	} catch (error) {
		return errorPage(msg, error);
	}
}

// ---------------------------------------------------------------------------
// Plugin definition
// ---------------------------------------------------------------------------

const plugin: SandboxedPlugin = {
	routes: {
		admin: {
			handler: async (routeCtx, ctx) => adminHandler(routeCtx, ctx),
		},
		"editor/duplicate": {
			permission: "content:create",
			handler: async (routeCtx, ctx): Promise<ContentEditorActionResponse> => {
				const msg = messagesFor(routeCtx.ui?.locale);
				const entry = routeCtx.ui?.entry;
				if (!entry) {
					return { toast: { type: "error", message: msg.notFound } };
				}
				try {
					const result = await duplicateEntry(ctx, entry.collection, entry.id, msg);
					if (!result.ok) {
						return { toast: { type: "error", message: result.error } };
					}
					return {
						toast: successToast(result, msg),
						navigate: {
							kind: "content",
							collection: result.collection,
							id: result.id,
							...(result.locale ? { locale: result.locale } : {}),
						},
					};
				} catch (error) {
					return {
						toast: {
							type: "error",
							message: error instanceof Error ? error.message : String(error),
						},
					};
				}
			},
		},
	},
};

export default plugin;
