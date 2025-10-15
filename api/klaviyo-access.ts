// api/klaviyo-access.ts
import type { VercelRequest, VercelResponse } from "@vercel/node";

const SHOP = process.env.SHOPIFY_SHOP!;
const TOKEN = process.env.SHOPIFY_TOKEN!;
const HOOK_SECRET = process.env.WEBHOOK_TOKEN!;
const API_VERSION = "2024-07";

type Access = "waitlist" | "level_1" | "level_2";
const levelToTag = (lvl: Access) =>
	lvl === "level_1" ? "level1" : lvl === "level_2" ? "level2" : "waitlist";

export default async function handler(req: VercelRequest, res: VercelResponse) {
	try {
		if (req.method !== "POST")
			return res.status(405).send("Method Not Allowed");

		if (!SHOP || !TOKEN || !HOOK_SECRET) {
			console.error("Missing envs", {
				hasSHOP: !!SHOP,
				hasTOKEN: !!TOKEN,
				hasHOOK: !!HOOK_SECRET,
			});
			return res
				.status(500)
				.json({ error: "Missing environment variables" });
		}

		const tokenHeader =
			(req.headers["x-webhook-token"] as string | undefined) ??
			(req.headers["X-Webhook-Token"] as string | undefined);
		if (tokenHeader !== HOOK_SECRET)
			return res.status(401).send("Unauthorized");

		// Body parsing: Vercel gives you parsed object for JSON; if string, parse it.
		const body =
			typeof req.body === "string"
				? JSON.parse(req.body)
				: req.body || {};
		const email = (body.email || "").trim().toLowerCase();
		const access: Access | undefined = body.access_level;
		if (!email || !access)
			return res.status(400).json({ error: "Invalid payload" });

		// Optional dry-run to bypass Shopify for testing
		const isDry = (req.headers["x-dry-run"] as string | undefined) === "1";
		if (isDry)
			return res.status(200).json({ ok: true, email, access, dry: true });

		const desiredTag = levelToTag(access);

		const existing = await searchCustomerByEmail(email);
		const id = existing?.id ?? (await createCustomer(email)).id;

		await setCustomerTags(id, [desiredTag]); // replace with exactly one tag

		return res
			.status(200)
			.json({ ok: true, email, tag: desiredTag, customerId: id });
	} catch (e: any) {
		console.error("klaviyo-access error", e?.stack || e?.message || e);
		return res.status(500).send("Internal Error");
	}
}

async function shopify(path: string, init?: RequestInit) {
	const url = `https://${SHOP}/admin/api/${API_VERSION}${path}`;
	const headers = {
		"X-Shopify-Access-Token": TOKEN,
		"Content-Type": "application/json",
	};
	const resp = await fetch(url, {
		...init,
		headers: { ...headers, ...(init?.headers || {}) } as any,
	});
	const text = await resp.text();
	if (!resp.ok) {
		console.error("Shopify error", resp.status, text);
		throw new Error(`Shopify ${resp.status}: ${text}`);
	}
	return text ? JSON.parse(text) : {};
}

async function searchCustomerByEmail(
	email: string
): Promise<{ id: number; tags: string[] } | null> {
	const data = await shopify(
		`/customers/search.json?query=${encodeURIComponent(`email:${email}`)}`
	);
	const c = (data as any).customers?.[0];
	if (!c) return null;
	const tags = (c.tags || "")
		.split(",")
		.map((s: string) => s.trim())
		.filter(Boolean);
	return { id: c.id, tags };
}

async function createCustomer(email: string): Promise<{ id: number }> {
	const data = await shopify(`/customers.json`, {
		method: "POST",
		body: JSON.stringify({ customer: { email, verified_email: true } }),
	});
	return { id: (data as any).customer.id };
}

async function setCustomerTags(id: number, tags: string[]) {
	await shopify(`/customers/${id}.json`, {
		method: "PUT",
		body: JSON.stringify({ customer: { id, tags: tags.join(", ") } }),
	});
}
