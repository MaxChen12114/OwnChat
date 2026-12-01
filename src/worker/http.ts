// src/worker/http.ts — Worker 的最小 HTTP 底座：统一响应构造与带超时 fetch。

export function resp(
  body: string,
  contentType: string = "text/plain; charset=utf-8",
  status: number = 200,
  extraHeaders: Record<string, string> = {}
): Response {
  return new Response(body, {
    status,
    headers: { "Content-Type": contentType, ...extraHeaders },
  });
}

// 带超时 fetch（不自动重试，避免浪费 token 额度）
export async function fetchWithTimeout(url: string, options: RequestInit, timeoutMs: number = 20000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    clearTimeout(timer);
    return res;
  } catch (e) {
    clearTimeout(timer);
    return new Response(
      `请求超时或网络错误: ${e.message}`,
      { status: 504, headers: { "Content-Type": "text/plain; charset=utf-8" } }
    );
  }
}
