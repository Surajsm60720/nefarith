import { NeedsRefresh, type AccountIdentity, type AdapterContext, type ConnectorAccount, type ConnectorAuth } from "../types.ts";
import { requestJson, type FetchLike } from "./http.ts";

/**
 * What Gmail and Google Calendar share: the Google sign-in (the installed-app flow with a
 * loopback redirect and PKCE, run by the Mac app: https://developers.google.com/identity/protocols/oauth2/native-app),
 * who an account is (the OpenID Connect userinfo endpoint), the accounts a call covers, and one
 * request helper that turns a 401 into NeedsRefresh and other failures into plain words.
 */

/** https://developers.google.com/identity/openid-connect/openid-connect (userinfo, from the discovery document). */
export const GOOGLE_USERINFO = "https://openidconnect.googleapis.com/v1/userinfo";
export const GOOGLE_SCOPE = (name: string) => `https://www.googleapis.com/auth/${name}`;
/** Who signed in: `sub`, `email`, `name`, `picture`. */
export const IDENTITY_SCOPES = ["openid", "email", "profile"] as const;

export const googleAuth = (scopes: string[]): ConnectorAuth => ({
  kind: "oauth",
  provider: "google",
  flow: "loopback",
  scopes: [...scopes, ...IDENTITY_SCOPES],
  multiAccount: true,
});

/** The setup both Google connectors ask for, set in the Mac app. */
export const googleClientConfig = [
  { key: "client_id", label: "Client ID", type: "text" as const, placeholder: "…apps.googleusercontent.com", required: true },
];
export const googleClientSecrets = [
  {
    key: "client_secret",
    label: "Client secret",
    help: "From the same Desktop app client in Google Cloud. Google lists it as optional for desktop apps; paste it if sign-in asks for it.",
    optional: true,
  },
];

export type GoogleDeps = { fetch: FetchLike; now: () => number; timeZone: () => string };

/** One account a call covers, with its token. */
export type GoogleAccount = { account: string; label: string; token: string };

/** How an account is named in answers: its email, else its name. */
export const accountLabel = (account: ConnectorAccount | undefined, id: string) => account?.email ?? account?.name ?? id;

/** The accounts a call covers: the one asked for, else every signed-in one with a token. */
export function accountsFor(ctx: AdapterContext): GoogleAccount[] {
  if (ctx.account && ctx.account !== "default") {
    const token = ctx.secretFor(ctx.account, "token");
    if (!token) throw new NeedsRefresh(ctx.account);
    return [{ account: ctx.account, label: accountLabel(ctx.accounts.find((entry) => entry.account === ctx.account), ctx.account), token }];
  }
  const list: GoogleAccount[] = [];
  for (const entry of ctx.accounts) {
    const token = ctx.secretFor(entry.account, "token");
    if (token) list.push({ account: entry.account, label: accountLabel(entry, entry.account), token });
  }
  if (!list.length) {
    // identify(): the fresh sign-in's token sits in the call's own slot.
    const token = ctx.secret("token");
    if (token) return [{ account: ctx.account ?? "new", label: "the new account", token }];
    throw new Error("No Google account is signed in.");
  }
  return list;
}

/** Exactly one account: the one asked for, the only one, or an error naming them so she can ask. */
export function oneAccount(ctx: AdapterContext, doing: string): GoogleAccount {
  const list = accountsFor(ctx);
  if (list.length === 1) return list[0]!;
  throw new Error(`Say which account to ${doing}: ${list.map((entry) => entry.label).join(", ")}.`);
}

export type GoogleRequest = { method?: string; query?: Record<string, string | number | boolean | string[] | undefined>; body?: unknown };

/**
 * One call to a Google API with the account's token. 401 → NeedsRefresh for that account; 404 →
 * null when `allow404`; anything else not OK → the service's own short reason.
 */
export async function googleCall<T>(deps: GoogleDeps, ctx: AdapterContext, who: GoogleAccount, url: string, request: GoogleRequest = {}, allow404 = false): Promise<T | null> {
  const target = new URL(url);
  for (const [key, value] of Object.entries(request.query ?? {})) {
    if (value === undefined) continue;
    if (Array.isArray(value)) for (const item of value) target.searchParams.append(key, item);
    else target.searchParams.set(key, String(value));
  }
  const headers: Record<string, string> = { Accept: "application/json", Authorization: `Bearer ${who.token}` };
  if (request.body !== undefined) headers["Content-Type"] = "application/json";
  const response = await requestJson(deps.fetch, target.toString(), {
    method: request.method ?? "GET",
    headers,
    body: request.body === undefined ? undefined : JSON.stringify(request.body),
    signal: ctx.signal,
  });
  if (response.status === 401) throw new NeedsRefresh(who.account);
  if (response.status === 404 && allow404) return null;
  if (response.status === 204) return {} as T;
  if (response.status < 200 || response.status >= 300) throw new Error(googleReason(response.status, response.body));
  return (response.body ?? {}) as T;
}

/** Google's `{error: {code, message, status}}` (or OAuth's `{error, error_description}`) in a line. */
export function googleReason(status: number, body: unknown): string {
  const error = (body as { error?: unknown } | null)?.error;
  let said = "";
  if (error && typeof error === "object") said = String((error as { message?: unknown }).message ?? "");
  else if (typeof error === "string") said = String((body as { error_description?: unknown }).error_description ?? error);
  said = said.replace(/\s+/g, " ").trim().slice(0, 160);
  if (status === 403 && /has not been used|is disabled|not been enabled/i.test(said)) return `the API isn't turned on in the owner's Google Cloud project (${said})`;
  if (status === 403 && /insufficient/i.test(said)) return "the sign-in doesn't allow this; sign in again so the new permissions are asked for";
  if (status === 429) return "Google asked for a pause (too many requests). Try again in a minute.";
  return said ? `${said} (HTTP ${status})` : `it answered HTTP ${status}`;
}

type UserInfo = { sub?: string; name?: string; email?: string; picture?: string };

/** Who the token belongs to, from the userinfo endpoint. */
export async function googleIdentify(deps: GoogleDeps, ctx: AdapterContext): Promise<AccountIdentity> {
  const token = ctx.secret("token");
  if (!token) throw new Error("No token came with the sign-in.");
  const who = await googleCall<UserInfo>(deps, ctx, { account: ctx.account ?? "new", label: "the new account", token }, GOOGLE_USERINFO);
  if (!who?.sub) throw new Error("Google didn't say whose account it is.");
  const identity: AccountIdentity = { account: who.sub, name: who.name?.trim() || who.email || "Google account" };
  if (who.email) identity.email = who.email;
  if (who.picture?.startsWith("https://")) identity.avatarUrl = who.picture;
  return identity;
}

/** Runs `work` for each account; one account's 401 still asks for its refresh (NeedsRefresh). */
export async function eachAccount<T>(accounts: GoogleAccount[], work: (who: GoogleAccount) => Promise<T>): Promise<{ who: GoogleAccount; value: T }[]> {
  return Promise.all(accounts.map(async (who) => ({ who, value: await work(who) })));
}
