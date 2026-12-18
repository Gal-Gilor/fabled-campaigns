// Cloudflare Turnstile server-side check. Off unless both keys are configured.

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const DEFAULT_TIMEOUT_MS = 5000;

/** Returns the secret only when both the secret and the public site key are set. */
export function getTurnstileSecret(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const secret = (env.TURNSTILE_SECRET_KEY ?? '').trim();
  const siteKey = (env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? '').trim();
  return secret && siteKey ? secret : null;
}

/** Never throws; any failure to reach Cloudflare is reported as 'unavailable'. */
export async function verifyTurnstileToken(
  secret: string,
  token: string,
  remoteIp: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<'valid' | 'invalid' | 'unavailable'> {
  if (!token) return 'invalid';
  try {
    const body = new URLSearchParams({ secret, response: token });
    if (remoteIp && remoteIp !== 'unknown') body.set('remoteip', remoteIp);
    const res = await fetchImpl(SITEVERIFY_URL, {
      method: 'POST',
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return 'unavailable';
    const data = (await res.json()) as { success?: unknown };
    if (data.success === true) return 'valid';
    if (data.success === false) return 'invalid';
    return 'unavailable';
  } catch {
    return 'unavailable';
  }
}
