import type { HttpTransportOptions, StatsSnapshot, Transport } from "./types.js";

export function httpTransport(options: HttpTransportOptions): Transport {
  const {
    url,
    apiKey,
    authHeader = "authorization",
    authScheme = "Bearer",
    headers = {},
    method = "POST",
    timeout = 5_000,
    transform,
    fetch: customFetch = fetch,
    onError,
  } = options;

  async function send(snapshot: StatsSnapshot): Promise<void> {
    const payload = transform ? transform(snapshot) : snapshot;
    const headersObj = typeof headers === "function" ? await headers() : headers;

    const requestHeaders: Record<string, string> = {
      "content-type": "application/json",
      ...headersObj,
    };

    if (apiKey) {
      if (authScheme === null) {
        requestHeaders[authHeader] = apiKey;
      } else {
        requestHeaders[authHeader] = `${authScheme} ${apiKey}`;
      }
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);

    let response: Response;
    try {
      response = await customFetch(url, {
        method,
        headers: requestHeaders,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch (error) {
      clearTimeout(timeoutId);
      onError?.(error);
      throw error;
    }

    clearTimeout(timeoutId);

    if (!response.ok) {
      const error = new Error(`HTTP ${response.status}: ${response.statusText}`);
      onError?.(error, response);
      throw error;
    }
  }

  return { send };
}
