const MAX_PROXY_BYTES = 512 * 1024 * 1024;

export function isAllowedGoogleMediaUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return false;
    return url.hostname === "googleusercontent.com" || url.hostname.endsWith(".googleusercontent.com");
  } catch {
    return false;
  }
}

export async function fetchGooglePhotosMedia(mediaUrl: string, accessToken: string): Promise<Response> {
  if (!isAllowedGoogleMediaUrl(mediaUrl)) {
    return new Response(JSON.stringify({ error: "Unexpected Google Photos media URL" }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  }
  if (!accessToken) {
    return new Response(JSON.stringify({ error: "Google access token required" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
  }

  const upstream = await fetch(mediaUrl, {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  const length = Number(upstream.headers.get("content-length") ?? "0");
  if (length > MAX_PROXY_BYTES) {
    return new Response(JSON.stringify({ error: "Google Photos file is too large to download" }), {
      status: 413,
      headers: { "content-type": "application/json" },
    });
  }
  return upstream;
}
