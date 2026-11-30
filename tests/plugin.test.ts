import { afterEach, describe, expect, it } from "vitest";

import {
	createPluginRuntimeTestHost,
	type PluginRuntimeTestHost,
} from "@emdash-cms/plugin-test";

let host: PluginRuntimeTestHost | undefined;

afterEach(async () => {
	await host?.dispose();
	host = undefined;
});

const BODY = [
	{
		_type: "block",
		_key: "b1",
		style: "normal",
		markDefs: [],
		children: [{ _type: "span", _key: "s1", text: "Hello world", marks: [] }],
	},
];

async function setupHost(): Promise<PluginRuntimeTestHost> {
	host = await createPluginRuntimeTestHost();
	await host.fixtures.collection({
		slug: "posts",
		label: "Posts",
		fields: [
			{ slug: "title", label: "Title", type: "string" },
			{ slug: "body", label: "Body", type: "portableText" },
			{ slug: "excerpt", label: "Excerpt", type: "text" },
			{ slug: "cover", label: "Cover", type: "image" },
			{ slug: "rating", label: "Rating", type: "number" },
		],
	});
	return host;
}

async function seedPublished(
	h: PluginRuntimeTestHost,
	data: Record<string, unknown> = {},
): Promise<string> {
	const item = await h.fixtures.content("posts", {
		data: {
			title: "Original Post",
			body: BODY,
			excerpt: "An excerpt",
			rating: 5,
			...data,
		},
		status: "published",
		slug: "original-post",
	});
	return item.id;
}

describe("editor action (route A)", () => {
	it("duplicates a published entry as a draft with the title suffix", async () => {
		const h = await setupHost();
		const sourceId = await seedPublished(h);

		const response = await h.admin.invokeEditorAction("duplicate-entry", "posts", sourceId);
		expect(response.toast?.type).toBe("success");
		expect(response.navigate?.kind).toBe("content");
		if (response.navigate?.kind !== "content") throw new Error("expected content navigation");
		const newId = response.navigate.id;
		expect(newId).not.toBe(sourceId);

		const created = await h.inspect.content.get("posts", newId);
		expect(created).not.toBeNull();
		expect(created?.status).toBe("draft");
		expect(created?.slug).not.toBe("original-post");
		expect(created?.data.title).toBe("Original Post（コピー）");
		expect(created?.data.excerpt).toBe("An excerpt");
		expect(created?.data.rating).toBe(5);
		expect(created?.data.body).toEqual(BODY);
	});

	it("copies taxonomy assignments, and skips them when the setting is off", async () => {
		const h = await setupHost();
		await h.fixtures.taxonomyDefinition({
			name: "tag",
			label: "Tags",
			collections: ["posts"],
			locale: "en",
		});
		const term = await h.fixtures.taxonomy({
			name: "tag",
			slug: "news",
			label: "News",
			locale: "en",
		});
		const created = await h.actions.content.create("posts", {
			data: { title: "Tagged Post", body: BODY },
			status: "published",
			locale: "en",
			taxonomies: { tag: [term.slug] },
		});
		if (!created.success) throw new Error(`seed failed: ${created.error.message}`);
		const sourceId = created.data.item.id;
		const sourceTerms = await h.inspect.content.terms("posts", sourceId);
		expect(sourceTerms.length).toBeGreaterThan(0);

		const response = await h.admin.invokeEditorAction("duplicate-entry", "posts", sourceId);
		if (response.navigate?.kind !== "content") throw new Error("expected content navigation");
		const terms = await h.inspect.content.terms("posts", response.navigate.id);
		expect(terms.map((t) => t.id)).toEqual(sourceTerms.map((t) => t.id));

		// With copyTaxonomies off, a second duplicate gets no terms.
		await h.fixtures.plugin.setting("copyTaxonomies", false);
		const second = await h.admin.invokeEditorAction("duplicate-entry", "posts", sourceId);
		if (second.navigate?.kind !== "content") throw new Error("expected content navigation");
		const secondTerms = await h.inspect.content.terms("posts", second.navigate.id);
		expect(secondTerms).toHaveLength(0);
	});

	it("refuses to duplicate a scheduled entry", async () => {
		const h = await setupHost();
		const scheduled = await h.fixtures.content("posts", {
			data: { title: "Future Post", body: BODY },
			status: "scheduled",
		});
		const before = await h.inspect.content.list("posts");

		const response = await h.admin.invokeEditorAction("duplicate-entry", "posts", scheduled.id);
		expect(response.toast?.type).toBe("error");
		expect(response.navigate).toBeUndefined();

		const after = await h.inspect.content.list("posts");
		expect(after).toHaveLength(before.length);
	});

	it("honours a custom title suffix setting", async () => {
		const h = await setupHost();
		await h.fixtures.plugin.setting("titleSuffix", " (copy)");
		const sourceId = await seedPublished(h);

		const response = await h.admin.invokeEditorAction("duplicate-entry", "posts", sourceId);
		if (response.navigate?.kind !== "content") throw new Error("expected content navigation");
		const created = await h.inspect.content.get("posts", response.navigate.id);
		expect(created?.data.title).toBe("Original Post (copy)");
	});
});

describe("admin pages (route B)", () => {
	it("lists entries without scheduled ones and duplicates from a row action", async () => {
		const h = await setupHost();
		const sourceId = await seedPublished(h);
		await h.fixtures.content("posts", {
			data: { title: "Future Post", body: BODY },
			status: "scheduled",
		});

		const page = await h.admin.loadPage("/duplicate");
		expect(JSON.stringify(page.blocks)).toContain("select_collection");

		const list = await h.admin.submit("/duplicate", "select_collection", { collection: "posts" });
		const listJson = JSON.stringify(list.blocks);
		expect(listJson).toContain("Original Post");
		expect(listJson).not.toContain("Future Post");

		const acted = await h.admin.act("/duplicate", "duplicate_entry", {
			value: { collection: "posts", entryId: sourceId },
		});
		expect(acted.toast?.type).toBe("success");
		const items = await h.inspect.content.list("posts");
		const draft = items.find((i) => i.status === "draft");
		expect(draft?.data.title).toBe("Original Post（コピー）");
	});

	it("reports a missing source entry as an error", async () => {
		const h = await setupHost();
		await seedPublished(h);
		const result = (await h.transport.invokeRoute("admin", {
			type: "block_action",
			action_id: "duplicate_entry",
			value: { collection: "posts", entryId: "does-not-exist" },
		})) as { toast?: { type: string } };
		expect(result.toast?.type).toBe("error");
	});

	it("saves settings through the settings page form", async () => {
		const h = await setupHost();
		const saved = await h.admin.submit("/settings", "save_settings", {
			titleSuffix: " (dup)",
			copyTaxonomies: true,
			copyMediaRefs: false,
			copyCustomFields: false,
		});
		expect(saved.toast?.type).toBe("success");
		expect(await h.inspect.setting("titleSuffix")).toBe(" (dup)");
		expect(await h.inspect.setting("copyMediaRefs")).toBe(false);
		expect(await h.inspect.setting("copyCustomFields")).toBe(false);
	});

	it("drops media and custom fields when their toggles are off", async () => {
		const h = await setupHost();
		const media = await h.fixtures.media({
			filename: "cover.png",
			mimeType: "image/png",
			bytes: new Uint8Array([137, 80, 78, 71]),
		});
		const sourceId = await seedPublished(h, { cover: media.id });
		await h.fixtures.plugin.setting("copyMediaRefs", false);
		await h.fixtures.plugin.setting("copyCustomFields", false);

		const response = await h.admin.invokeEditorAction("duplicate-entry", "posts", sourceId);
		if (response.navigate?.kind !== "content") throw new Error("expected content navigation");
		const created = await h.inspect.content.get("posts", response.navigate.id);
		expect(created?.data.cover).toBeUndefined();
		expect(created?.data.rating).toBeUndefined();
		expect(created?.data.title).toBe("Original Post（コピー）");
		expect(created?.data.excerpt).toBe("An excerpt");
	});
});
