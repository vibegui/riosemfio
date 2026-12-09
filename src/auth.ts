// /mcp auth (same scheme as builders-day): the deco.chat identity JWT for an ADMIN_EMAILS address, or ADMIN_TOKEN.
import type { Env } from "./ops";

/**
 * deco.chat (formerly vibebook) sends `X-Vibebook-Identity` on every call: an EdDSA JWT,
 * 5 min, iss = deco.chat, aud = the connection URL, email = who's calling. Keys at /.well-known/jwks.json.
 */
const ISS = "https://chat.decocms.com";
const ISSUERS = [ISS, "https://vibebook.dev"]; // old iss still valid
const JWKS_TTL = 10 * 60_000;

let jwks: { at: number; keys: Map<string, CryptoKey> } | null = null;

async function key(kid: string): Promise<CryptoKey | undefined> {
	// An unknown kid refetches at most once a minute: a forged header isn't a fetch per request.
	const age = jwks ? Date.now() - jwks.at : Infinity;
	if (age > JWKS_TTL || (!jwks?.keys.has(kid) && age > 60_000)) {
		const res = await fetch(`${ISS}/.well-known/jwks.json`);
		if (!res.ok) {
			console.warn(JSON.stringify({ mcp_identity: "jwks_fetch", status: res.status, kid }));
			return jwks?.keys.get(kid);
		}
		const { keys } = (await res.json()) as { keys: (JsonWebKey & { kid: string })[] };
		const map = new Map<string, CryptoKey>();
		for (const k of keys) {
			if (k.kty === "OKP" && k.crv === "Ed25519") map.set(k.kid, await crypto.subtle.importKey("jwk", k, { name: "Ed25519" }, false, ["verify"]));
		}
		jwks = { at: Date.now(), keys: map };
	}
	return jwks?.keys.get(kid);
}

/** Test hook: forget the cached keys. */
export const resetJwks = () => void (jwks = null);

const b64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const json = (s: string) => JSON.parse(new TextDecoder().decode(b64url(s)));

/** The caller's email if the deco.chat JWT is valid for this URL, else null. */
export async function decoChatEmail(req: Request, now = Date.now()): Promise<string | null> {
	const jwt = req.headers.get("x-vibebook-identity");
	if (!jwt) return null;
	const no = (reason: string, o: object = {}) => (console.warn(JSON.stringify({ mcp_identity: reason, ...o })), null);
	try {
		const [h, b, s] = jwt.split(".");
		const head = json(h);
		if (head.alg !== "EdDSA" || typeof head.kid !== "string") return no("bad_header", { alg: head.alg });
		const k = await key(head.kid);
		if (!k) return no("no_key", { kid: head.kid, known: [...(jwks?.keys.keys() ?? [])] });
		if (!(await crypto.subtle.verify({ name: "Ed25519" }, k, b64url(s), new TextEncoder().encode(`${h}.${b}`)))) return no("bad_sig", { kid: head.kid });
		const p = json(b);
		const url = new URL(req.url);
		const aud = url.origin + url.pathname;
		if (!ISSUERS.includes(p.iss)) return no("bad_iss", { iss: p.iss });
		if (!(p.aud === aud || (Array.isArray(p.aud) && p.aud.includes(aud)))) return no("bad_aud", { want: aud, got: p.aud });
		if (typeof p.exp !== "number" || p.exp * 1000 < now) return no("expired", { exp: p.exp, now });
		if (typeof p.email !== "string") return no("no_email");
		return p.email.toLowerCase();
	} catch (e) {
		return no("error", { error: String(e) });
	}
}

export async function mcpAuthorized(req: Request, env: Env): Promise<boolean> {
	const email = await decoChatEmail(req);
	if (email) {
		const admins = (env.ADMIN_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase());
		if (admins.includes(email)) return true;
		console.warn(JSON.stringify({ mcp_identity: "not_admin", email }));
	}
	// ADMIN_TOKEN via `Authorization: Bearer`, `x-mcp-auth`, or `?token=` for clients that only store a URL.
	const expected = env.ADMIN_TOKEN;
	const u = new URL(req.url);
	const got = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? req.headers.get("x-mcp-auth") ?? u.searchParams.get("token");
	return !!expected && !!got && same(got, expected);
}

/** Constant-time string compare. */
function same(a: string, b: string) {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return diff === 0;
}
