/**
 * dashboard-web/lib/trusted-hosts.mjs — Host header allowlist.
 *
 * Binding to 127.0.0.1 does not stop DNS rebinding: a hostile site can
 * re-point its own domain at 127.0.0.1, and the browser then treats the
 * dashboard as part of that site. The Host header still carries the
 * attacker's domain, so only names we know are ours may be served.
 */

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const HOST_RE = /^(\[[0-9a-f:]+\]|[a-z0-9._-]+)(?::\d{1,5})?$/;
const TAILNET_CACHE_MS = 30_000;

/** Lowercased hostname without the port, or '' if the header is malformed. */
export function hostnameFromHeader(header) {
  const match = HOST_RE.exec(String(header || '').trim().toLowerCase());
  return match ? match[1] : '';
}

/** Names this device answers to on its tailnet: full, short, and IP. */
export function tailnetHostnames(status) {
  if (!status?.available) return [];
  const dnsName = String(status.dnsName || '').toLowerCase();
  return [dnsName, dnsName.split('.')[0], status.ip].filter(Boolean);
}

/**
 * Build the Host check. The tailnet lookup shells out to the Tailscale
 * CLI, so it runs only for non-loopback hosts while a tailnet mode is on,
 * and at most once per cache window. The mode is read on every call so a
 * change in Settings applies without a restart.
 */
export function createHostCheck({
  tailnetMode = () => 'off',
  detectTailnet = () => null,
  now = Date.now,
} = {}) {
  let cachedNames = new Set();
  let expiresAt = -Infinity;

  return (header) => {
    const hostname = hostnameFromHeader(header);
    if (!hostname) return false;
    if (LOOPBACK_HOSTS.has(hostname)) return true;
    if (tailnetMode() === 'off') return false;
    if (now() >= expiresAt) {
      cachedNames = new Set(tailnetHostnames(detectTailnet()));
      expiresAt = now() + TAILNET_CACHE_MS;
    }
    return cachedNames.has(hostname);
  };
}
