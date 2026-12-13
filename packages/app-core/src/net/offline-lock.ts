import { MangaError } from "@manga/contracts";
import type { FetchLike } from "../metadata/bangumi.ts";
import { normalizeHostname } from "./address.ts";

/**
 * Transport-layer 0-Byte Offline Privacy Lock.
 * When enabled (via `MANGA_OFFLINE_LOCK=1` or runtime toggle), EVERY outbound HTTP/fetch request
 * is rejected synchronously BEFORE any DNS lookup, socket open, or external byte transmission.
 */
export const OFFLINE_PRIVACY_LOCK_ENV = "MANGA_OFFLINE_LOCK";

const MAX_GUARDED_REDIRECTS = 10;

export function isOfflinePrivacyLockEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env[OFFLINE_PRIVACY_LOCK_ENV]?.trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

function isLoopbackHost(hostname: string): boolean {
  const host = normalizeHostname(hostname);
  return host === "127.0.0.1" || host === "::1" || host === "localhost";
}

export type OfflinePrivacyLockOptions = {
  /** Override initial lock state; defaults to `isOfflinePrivacyLockEnv(env)`. */
  enabled?: boolean;
  /**
   * When true, permits `http://`/`https://` to literal loopback (`127.0.0.1`, `::1`, `localhost`)
   * while still blocking all external hosts and any redirect that leaves loopback. Defaults to false (strict 0-byte).
   */
  allowLoopback?: boolean;
  env?: NodeJS.ProcessEnv;
};

export class OfflinePrivacyLock {
  private enabled: boolean;
  private readonly allowLoopback: boolean;
  private blockedCount = 0;

  constructor(options: OfflinePrivacyLockOptions = {}) {
    this.enabled = options.enabled ?? isOfflinePrivacyLockEnv(options.env);
    this.allowLoopback = options.allowLoopback ?? false;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(next: boolean): void {
    this.enabled = Boolean(next);
  }

  getBlockedCount(): number {
    return this.blockedCount;
  }

  resetBlockedCount(): void {
    this.blockedCount = 0;
  }

  isAllowedUrl(rawUrl: string): boolean {
    if (!this.enabled) return true;
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return false;
    }
    if (!this.allowLoopback) return false;
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return isLoopbackHost(parsed.hostname);
  }

  assertAllowed(rawUrl: string, channel = "fetch"): void {
    if (!this.enabled) return;
    if (this.isAllowedUrl(rawUrl)) return;
    this.blockedCount += 1;
    let host = "";
    try {
      host = normalizeHostname(new URL(rawUrl).hostname);
    } catch {
      host = "";
    }
    throw new MangaError("FORBIDDEN", "outbound network access is blocked by offline privacy lock", {
      details: {
        reason: "offline-privacy-lock",
        channel,
        ...(host ? { host } : {}),
      },
    });
  }

  /** Rejects non-HTTP outbound transports (e.g. BitTorrent DHT/tracker/peer sockets) whenever the offline privacy lock is active. */
  assertNetworkAllowed(channel = "network"): void {
    if (!this.enabled) return;
    this.blockedCount += 1;
    throw new MangaError("FORBIDDEN", "outbound network access is blocked by offline privacy lock", {
      details: {
        reason: "offline-privacy-lock",
        channel,
      },
    });
  }
}

export function isOfflinePrivacyLockError(error: unknown): boolean {
  return error instanceof MangaError && error.details.reason === "offline-privacy-lock";
}

function urlStringOf(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

/**
 * Wrap any `FetchLike` implementation with transport-layer offline privacy lock enforcement.
 * When locked:
 * - Blocks before invoking `baseFetch` (0 DNS lookups, 0 TCP connects, 0 outbound bytes).
 * - If `allowLoopback` is enabled and caller requested `redirect: "follow"` (or default), validates
 *   every redirect hop manually so a local server cannot redirect traffic to an external host.
 */
export function createOfflineGuardedFetch(
  baseFetch: FetchLike,
  lock: OfflinePrivacyLock,
): FetchLike {
  return async (url, init) => {
    const targetUrl = urlStringOf(url);
    if (!lock.isEnabled()) {
      return baseFetch(targetUrl, init);
    }
    lock.assertAllowed(targetUrl, "fetch");
    const requestedRedirect = init?.redirect ?? "follow";
    if (requestedRedirect === "manual") {
      return baseFetch(targetUrl, init);
    }
    let currentUrl = targetUrl;
    let currentInit = { ...init, redirect: "manual" as const };
    for (let hop = 0; hop <= MAX_GUARDED_REDIRECTS; hop += 1) {
      lock.assertAllowed(currentUrl, hop === 0 ? "fetch" : "fetch-redirect");
      const response = await baseFetch(currentUrl, currentInit);
      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && location) {
        if (requestedRedirect === "error") {
          void response.body?.cancel().catch(() => undefined);
          throw new TypeError("redirect is not allowed when redirect mode is error");
        }
        let nextUrl: string;
        try {
          nextUrl = new URL(location, currentUrl).toString();
        } catch {
          void response.body?.cancel().catch(() => undefined);
          throw new MangaError("FORBIDDEN", "invalid redirect target blocked by offline privacy lock", {
            details: { reason: "offline-privacy-lock", channel: "fetch-redirect" },
          });
        }
        void response.body?.cancel().catch(() => undefined);
        lock.assertAllowed(nextUrl, "fetch-redirect");
        currentUrl = nextUrl;
        if (response.status === 303 && currentInit.method && currentInit.method !== "GET" && currentInit.method !== "HEAD") {
          const { body: _dropped, ...rest } = currentInit;
          currentInit = { ...rest, method: "GET", redirect: "manual" };
        }
        continue;
      }
      return response;
    }
    throw new MangaError("PROVIDER_UNAVAILABLE", "too many redirects", { details: { reason: "redirects" } });
  };
}
