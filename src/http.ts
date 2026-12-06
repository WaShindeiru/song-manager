import { setTimeout as sleep } from "node:timers/promises";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";

export interface RequestOptions {
  method?: string;
  headers: Record<string, string>;
  body?: unknown;
}

/**
 * fetch + JSON for provider APIs: retries on 429 (honouring Retry-After) and
 * turns error responses into HTTPExceptions with the provider's message.
 */
export async function requestJson<T>(serviceName: string, url: string, opts: RequestOptions, attempt = 0): Promise<T> {
  const method = opts.method ?? "GET";
  const res = await fetch(url, {
    method,
    headers: opts.headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });

  if (res.status === 429 && attempt < 3) {
    await sleep(Number(res.headers.get("Retry-After") ?? "1") * 1000);
    return requestJson<T>(serviceName, url, opts, attempt + 1);
  }

  const text = await res.text();
  if (!res.ok) {
    const status = [401, 403, 404, 409, 429].includes(res.status) ? res.status : 502;
    throw new HTTPException(status as ContentfulStatusCode, {
      message: `${serviceName} ${method} ${new URL(url).pathname} failed (${res.status}): ${errorDetail(text)}`,
    });
  }
  return (text ? JSON.parse(text) : undefined) as T;
}

/** Extracts a readable message from Spotify ({error:{message}}) or JSON:API ({errors:[{detail}]}) errors. */
function errorDetail(text: string): string {
  try {
    const body = JSON.parse(text) as {
      error?: { message?: string } | string;
      errors?: { detail?: string; title?: string; code?: string }[];
    };
    if (typeof body.error === "string") return body.error;
    if (body.error?.message) return body.error.message;
    const first = body.errors?.[0];
    if (first) return first.detail ?? first.title ?? first.code ?? text;
  } catch {
    // not JSON
  }
  return text || "(empty response)";
}
