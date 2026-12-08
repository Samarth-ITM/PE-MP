import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

export type DnsLookupFn = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata',
]);

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true; // multicast/reserved
  return false;
}

function isPrivateOrReservedIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === '::1' || normalized === '::') return true;
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // unique local
  if (normalized.startsWith('fe80:')) return true; // link-local
  if (normalized.startsWith('::ffff:')) {
    const mappedV4 = normalized.slice('::ffff:'.length);
    return isPrivateOrReservedIpv4(mappedV4);
  }
  return false;
}

export function isUnsafeIpAddress(ip: string): boolean {
  const ipVersion = net.isIP(ip);
  if (ipVersion === 4) {
    return isPrivateOrReservedIpv4(ip);
  }
  if (ipVersion === 6) {
    return isPrivateOrReservedIpv6(ip);
  }
  return true;
}

export interface CallbackValidationOptions {
  allowLocalhostHttp?: boolean;
}

/**
 * Validates that a configured callback URL is well-formed and does not target
 * unsafe schemes, embedded credentials, loopback/private/link-local/metadata addresses.
 */
export function validateSafeCallbackUrl(
  rawUrl: string,
  options: CallbackValidationOptions = {}
): string {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Callback URL must be a valid URL.');
  }

  if (parsed.username || parsed.password) {
    throw new Error('Callback URL must not contain embedded credentials.');
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const isLocalHost =
    host === 'localhost' || host === '127.0.0.1' || host === '::1';

  if (options.allowLocalhostHttp && isLocalHost && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
    return parsed.toString();
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('Callback URL must use HTTPS.');
  }

  if (
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost')
  ) {
    throw new Error(`Callback URL hostname "${host}" is not allowed.`);
  }

  if (net.isIP(host) !== 0 && isUnsafeIpAddress(host)) {
    throw new Error('Callback URL IP address is in a private or reserved range.');
  }

  return parsed.toString();
}

/**
 * Performs DNS resolution check immediately before live HTTP callback dispatch to block DNS-to-private-IP SSRF.
 */
export async function assertSafeResolvedCallbackHost(
  callbackUrl: string,
  options: CallbackValidationOptions = {},
  lookup: DnsLookupFn = (hostname) => dns.lookup(hostname, { all: true })
): Promise<void> {
  const validated = validateSafeCallbackUrl(callbackUrl, options);
  const parsed = new URL(validated);
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');

  if (options.allowLocalhostHttp && (host === 'localhost' || host === '127.0.0.1' || host === '::1')) {
    return;
  }

  if (net.isIP(host) !== 0) {
    if (isUnsafeIpAddress(host)) {
      throw new Error('Callback IP address is blocked.');
    }
    return;
  }

  const records = await lookup(host);
  if (!records || records.length === 0) {
    throw new Error('Callback hostname did not resolve.');
  }
  for (const record of records) {
    if (isUnsafeIpAddress(record.address)) {
      throw new Error('Callback hostname resolved to a blocked private or reserved IP address.');
    }
  }
}

export interface SafeCallbackPostRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
  allowLocalhostHttp?: boolean;
  dnsLookup?: DnsLookupFn;
}

export interface SafeCallbackPostResponse {
  status: number;
}

function isAllowedAddress(
  address: string,
  hostname: string,
  allowLocalhostHttp: boolean
): boolean {
  const isLoopbackIp = address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
  const isLocalHostName =
    hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
  if (allowLocalhostHttp && isLocalHostName && isLoopbackIp) {
    return true;
  }
  return !isUnsafeIpAddress(address);
}

/**
 * Sends a POST callback using Node http/https with a single pinned DNS lookup on socket connect
 * and zero automatic redirect following, preventing DNS-rebinding TOCTOU and redirect SSRF.
 */
export async function postSafeJsonCallback(
  request: SafeCallbackPostRequest
): Promise<SafeCallbackPostResponse> {
  const allowLocalhostHttp = Boolean(request.allowLocalhostHttp);
  const validatedUrl = validateSafeCallbackUrl(request.url, { allowLocalhostHttp });
  const parsed = new URL(validatedUrl);
  const lookupFn: DnsLookupFn =
    request.dnsLookup ?? ((hostname) => dns.lookup(hostname, { all: true }));

  const transport = parsed.protocol === 'https:' ? https : http;
  const bodyBuffer = Buffer.from(request.body, 'utf8');

  const customLookup: NonNullable<http.RequestOptions['lookup']> = (
    hostname,
    options,
    callback
  ) => {
    const normalizedHost = hostname.toLowerCase().replace(/^\[|\]$/g, '');
    void lookupFn(normalizedHost)
      .then((records) => {
        if (!records || records.length === 0) {
          callback(new Error('Callback hostname did not resolve.'), '', 4);
          return;
        }

        for (const record of records) {
          if (!isAllowedAddress(record.address, normalizedHost, allowLocalhostHttp)) {
            callback(
              new Error('Callback hostname resolved to a blocked private or reserved IP address.'),
              '',
              4
            );
            return;
          }
        }

        const requestedFamily =
          typeof options === 'object' && options !== null ? options.family : undefined;
        const filtered =
          requestedFamily === 4 || requestedFamily === 6
            ? records.filter((r) => r.family === requestedFamily)
            : records;

        const chosen = filtered.length > 0 ? filtered : records;
        const wantsAll = typeof options === 'object' && options !== null && Boolean(options.all);

        if (wantsAll) {
          (
            callback as unknown as (
              err: NodeJS.ErrnoException | null,
              addresses: Array<{ address: string; family: number }>
            ) => void
          )(
            null,
            chosen.map((r) => ({ address: r.address, family: r.family }))
          );
        } else {
          callback(null, chosen[0].address, chosen[0].family);
        }
      })
      .catch((err) => {
        callback(err instanceof Error ? err : new Error('DNS lookup failed'), '', 4);
      });
  };

  return new Promise<SafeCallbackPostResponse>((resolve, reject) => {
    const req = transport.request(
      parsed,
      {
        method: 'POST',
        headers: {
          ...request.headers,
          'Content-Length': String(bodyBuffer.byteLength),
        },
        lookup: customLookup,
        signal: AbortSignal.timeout(request.timeoutMs),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        res.resume();

        if (status >= 300 && status < 400) {
          reject(new Error(`Callback attempted disallowed redirect (HTTP ${status}).`));
          return;
        }

        resolve({ status });
      }
    );

    req.on('error', (err) => {
      reject(err);
    });

    req.write(bodyBuffer);
    req.end();
  });
}
