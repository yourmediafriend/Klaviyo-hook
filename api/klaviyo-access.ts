// Vercel serverless function for Klaviyo → Shopify tag sync
const SHOP = process.env.SHOPIFY_SHOP!;
const TOKEN = process.env.SHOPIFY_TOKEN!;
const HOOK_SECRET = process.env.WEBHOOK_TOKEN!;
const API_VERSION = "2024-07"; // keep in sync with your store

type Body = {
	email?: string;
	access_level?: "waitlist" | "level_1" | "level_2";
};

const levelToTag = (lvl: Body["access_level"]) =>
	lvl === "level_1" ? "level1" : lvl === "level_2" ? "level2" : "waitlist";

export default async function handler(req: Request): Promise<Response> {
	if (req.method !== "POST")
		return new Response("Method Not Allowed", { status: 405 });
	if (req.headers.get("x-webhook-token") !== HOOK_SECRET)
		return new Response("Unauthorized", { status: 401 });

	let body: Body;
	try {
		body = await req.json();
	} catch {
		return new Response("Bad JSON", { status: 400 });
	}

	const email = (body.email || "").trim().toLowerCase();
	const access = body.access_level;
	if (!email || !access)
		return new Response("Invalid payload", { status: 400 });

	const desiredTag = levelToTag(access);

	try {
		const existing = await searchCustomerByEmail(email);
		const id = existing?.id ?? (await createCustomer(email)).id;

		// Replace with exactly one of our tags; preserve other unrelated tags if you need to
		await setCustomerTags(id, [desiredTag]);

		return new Response(
			JSON.stringify({ ok: true, email, tag: desiredTag }),
			{
				status: 200,
				headers: { "Content-Type": "application/json" },
			}
		);
	} catch (e: any) {
		console.error("webhook error", e?.message || e);
		return new Response("Internal Error", { status: 500 });
	}
}

async function shopify(path: string, init?: RequestInit) {
	const url = `https://${SHOP}/admin/api/${API_VERSION}${path}`;
	const headers = {
		"X-Shopify-Access-Token": TOKEN,
		"Content-Type": "application/json",
	};
	const res = await fetch(url, {
		...init,
		headers: { ...headers, ...(init?.headers || {}) },
	});
	if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
	return res.json();
}

async function searchCustomerByEmail(
	email: string
): Promise<{ id: number; tags: string[] } | null> {
	const data = await shopify(
		`/customers/search.json?query=${encodeURIComponent(`email:${email}`)}`
	);
	const c = data.customers?.[0];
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
	return { id: data.customer.id };
}

async function setCustomerTags(id: number, tags: string[]) {
	// If you must preserve unrelated tags:
	//   fetch current tags, remove our three, then merge desired.
	await shopify(`/customers/${id}.json`, {
		method: "PUT",
		body: JSON.stringify({ customer: { id, tags: tags.join(", ") } }),
	});
}
