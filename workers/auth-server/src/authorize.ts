import {
	AuthorizationError,
	authorizationErrorRedirect,
	CimdFetchError,
	type OAuthHelpers,
} from "@cloudflare/workers-oauth-provider";
import { type AuthProps, GOOGLE_CALLBACK_PATH, grantedScopes } from "./config";
import {
	exchangeGoogleCode,
	googleAuthorizeUrl,
	GoogleSignInError,
	pkceChallenge,
	randomToken,
	verifyGoogleIdToken,
} from "./google";
import { consentPage, htmlResponse, messagePage } from "./pages";
import { isAllowedRedirectUri, isAllowedUser, parseAllowedHosts } from "./policy";

/** Saved between the redirect to Google and its callback. Encrypted by the library, never sent to Google. */
interface UpstreamData {
	verifier: string;
	nonce: string;
}

function redirect(location: string, base?: Headers): Response {
	const headers = new Headers(base);
	headers.set("Location", location);
	headers.set("Cache-Control", "no-store");
	return new Response(null, { status: 302, headers });
}

function isConfigured(env: Env): boolean {
	return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.ALLOWED_EMAIL);
}

function notConfiguredResponse(): Response {
	return htmlResponse(
		messagePage("Setup is not complete", "Sign-in is not set up on the server yet, so you cannot connect."),
		503,
	);
}

function redirectNotAllowedResponse(base?: Headers): Response {
	return htmlResponse(
		messagePage("Cannot connect", "This app's redirect target is not allowed."),
		400,
		base,
	);
}

/** GET /authorize: validate the request and show the consent page. */
async function showConsent(request: Request, env: Env, oauth: OAuthHelpers): Promise<Response> {
	const authRequest = await oauth.parseAuthRequest(request);
	if (!isAllowedRedirectUri(authRequest.redirectUri, parseAllowedHosts(env.ALLOWED_REDIRECT_HOSTS))) {
		return redirectNotAllowedResponse();
	}
	// describeConsent first: a failed client lookup then leaves nothing in KV.
	const details = await oauth.describeConsent(authRequest);
	const consent = await oauth.beginConsent(authRequest);
	return htmlResponse(consentPage(details, consent.handle), 200, consent.headers);
}

/** POST /authorize: the owner pressed Allow or Deny. Allow continues to Google. */
async function submitConsent(request: Request, env: Env, oauth: OAuthHelpers): Promise<Response> {
	const form = await request.formData();
	const handle = String(form.get("handle") ?? "");

	if (form.get("decision") !== "approve") {
		const denied = await oauth.denyConsent(request, handle);
		return redirect(denied.redirectTo, denied.headers);
	}

	const approved = await oauth.approveConsent(request, handle);
	if (!isAllowedRedirectUri(approved.request.redirectUri, parseAllowedHosts(env.ALLOWED_REDIRECT_HOSTS))) {
		return redirectNotAllowedResponse(approved.headers);
	}

	const data: UpstreamData = { verifier: randomToken(), nonce: randomToken() };
	const upstream = await oauth.beginUpstream(approved.request, { data, headers: approved.headers });
	const location = googleAuthorizeUrl({
		clientId: env.GOOGLE_CLIENT_ID,
		redirectUri: new URL(GOOGLE_CALLBACK_PATH, env.ISSUER).toString(),
		state: upstream.state,
		codeChallenge: await pkceChallenge(data.verifier),
		nonce: data.nonce,
	});
	return redirect(location, upstream.headers);
}

/** GET /callback: Google sent the browser back. Check who signed in, then finish. */
async function finishSignIn(request: Request, env: Env, oauth: OAuthHelpers): Promise<Response> {
	const resumed = await oauth.finishUpstream<UpstreamData>(request);
	const params = new URL(request.url).searchParams;
	const code = params.get("code");

	if (params.get("error") || !code) {
		// The owner declined at Google, or Google failed. Tell the client.
		return redirect(authorizationErrorRedirect(resumed.request, "access_denied"), resumed.headers);
	}
	if (!isAllowedRedirectUri(resumed.request.redirectUri, parseAllowedHosts(env.ALLOWED_REDIRECT_HOSTS))) {
		return redirectNotAllowedResponse(resumed.headers);
	}
	if (!resumed.data || typeof resumed.data.verifier !== "string" || typeof resumed.data.nonce !== "string") {
		throw new Error("Upstream sign-in data is missing");
	}

	let identity;
	try {
		const idToken = await exchangeGoogleCode({
			code,
			codeVerifier: resumed.data.verifier,
			clientId: env.GOOGLE_CLIENT_ID,
			clientSecret: env.GOOGLE_CLIENT_SECRET,
			redirectUri: new URL(GOOGLE_CALLBACK_PATH, env.ISSUER).toString(),
		});
		identity = await verifyGoogleIdToken(idToken, {
			clientId: env.GOOGLE_CLIENT_ID,
			nonce: resumed.data.nonce,
		});
	} catch (error) {
		if (!(error instanceof GoogleSignInError)) throw error;
		console.warn(JSON.stringify({ event: "google_sign_in_failed", reason: error.reason }));
		return htmlResponse(
			messagePage("Google sign-in failed", "Start connecting again from the beginning."),
			502,
			resumed.headers,
		);
	}

	if (!isAllowedUser(identity, env.ALLOWED_EMAIL)) {
		// Do not log the address: it belongs to whoever tried to sign in.
		console.warn(JSON.stringify({ event: "sign_in_denied", emailVerified: identity.emailVerified }));
		return htmlResponse(
			messagePage(
				"This Google account cannot use anki-talk",
				"Start connecting again from the beginning and choose the registered Google account.",
			),
			403,
			resumed.headers,
		);
	}

	const props: AuthProps = { sub: identity.sub, email: identity.email };
	const { redirectTo } = await oauth.completeAuthorization({
		request: resumed.request,
		userId: identity.sub,
		metadata: {},
		scope: grantedScopes(resumed.request.scope),
		props,
	});
	return redirect(redirectTo, resumed.headers);
}

/**
 * Handles the application-owned part of the authorization flow:
 * GET and POST /authorize, and GET /callback.
 */
export async function handleAuthorizationFlow(
	request: Request,
	env: Env,
	oauth: OAuthHelpers,
	route: "authorize" | "callback",
): Promise<Response> {
	if (!isConfigured(env)) return notConfiguredResponse();

	try {
		if (route === "callback") {
			if (request.method !== "GET") return methodNotAllowed("GET");
			return await finishSignIn(request, env, oauth);
		}
		if (request.method === "GET") return await showConsent(request, env, oauth);
		if (request.method === "POST") return await submitConsent(request, env, oauth);
		return methodNotAllowed("GET, POST");
	} catch (error) {
		// A redirect back to the client is only safe once the library validated the
		// client and its exact redirect URI. Everything else is shown here.
		if (error instanceof AuthorizationError && error.redirectTo) {
			return redirect(error.redirectTo);
		}
		if (error instanceof AuthorizationError) {
			return htmlResponse(messagePage("Cannot connect", error.description), 400);
		}
		if (error instanceof CimdFetchError) {
			return htmlResponse(messagePage("Cannot connect", "This app could not be verified."), 400);
		}
		throw error;
	}
}

function methodNotAllowed(allow: string): Response {
	return new Response("Method Not Allowed", { status: 405, headers: { Allow: allow } });
}
