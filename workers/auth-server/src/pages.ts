import type { ConsentDescription } from "@cloudflare/workers-oauth-provider";

/**
 * Escapes text for HTML. Client names, redirect URIs and scopes come from
 * whoever registered the client, so every value on a page goes through this.
 */
export function escapeHtml(value: string): string {
	return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

const PAGE_STYLE = `
	body { font-family: -apple-system, "Hiragino Sans", "Noto Sans JP", sans-serif; background: #f5f5f7; color: #1a1a1a; margin: 0; padding: 24px; line-height: 1.7; }
	main { max-width: 480px; margin: 0 auto; background: #fff; border-radius: 16px; padding: 24px; }
	h1 { font-size: 20px; margin: 0 0 16px; }
	p { margin: 0 0 12px; }
	.note { color: #555; font-size: 14px; }
	.warning { background: #fff4ce; border-radius: 8px; padding: 12px; }
	.actions { display: flex; gap: 12px; margin-top: 20px; }
	button { flex: 1; font-size: 16px; padding: 12px; border-radius: 10px; border: 1px solid #c7c7cc; background: #fff; }
	button.primary { background: #1a73e8; border-color: #1a73e8; color: #fff; }
`;

function page(title: string, body: string): string {
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<style>${PAGE_STYLE}</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>`;
}

/** The consent page: who is asking, where the access goes, and Allow / Deny. */
export function consentPage(details: ConsentDescription, handle: string): string {
	const name = escapeHtml(details.clientName);
	const origin = details.clientDomain
		? `This app is published by <strong>${escapeHtml(details.clientDomain)}</strong>.`
		: "This app registered itself, and its name has not been verified.";
	const loopbackWarning = details.redirectIsLoopback
		? `<p class="warning"><strong>Access will be sent to an app on this device.</strong> Continue only if you started connecting just now.</p>`
		: "";
	return page(
		"Allow access to anki-talk",
		`<h1>Allow ${name} to use anki-talk?</h1>
<p>If you allow it, this app can read your Anki vocabulary and reserve expressions you want to learn.</p>
<p>${origin}</p>
<p>Access will be sent to: <strong>${escapeHtml(details.redirectHost)}</strong></p>
${loopbackWarning}
<p class="note">"Allow" takes you to Google sign-in. The connection is made only if you sign in with the registered Google account.</p>
<form method="post">
<input type="hidden" name="handle" value="${escapeHtml(handle)}">
<div class="actions">
<button type="submit" name="decision" value="deny">Deny</button>
<button type="submit" name="decision" value="approve" class="primary">Allow</button>
</div>
</form>`,
	);
}

/** A page for a failure that must not be sent back to the client as a redirect. */
export function messagePage(title: string, message: string): string {
	return page(title, `<h1>${escapeHtml(title)}</h1>\n<p>${escapeHtml(message)}</p>`);
}

/** Headers for a page this server renders itself: no caching, no framing, no scripts. */
export function htmlHeaders(base?: Headers): Headers {
	const headers = new Headers(base);
	headers.set("Content-Type", "text/html; charset=utf-8");
	headers.set("Cache-Control", "no-store");
	headers.set("X-Content-Type-Options", "nosniff");
	headers.set("X-Frame-Options", "DENY");
	headers.set("Referrer-Policy", "no-referrer");
	// No form-action directive: after the form is posted, the server redirects
	// to Google or back to the client, and browsers apply form-action to those redirects.
	headers.set(
		"Content-Security-Policy",
		"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
	);
	return headers;
}

export function htmlResponse(html: string, status: number, base?: Headers): Response {
	return new Response(html, { status, headers: htmlHeaders(base) });
}
