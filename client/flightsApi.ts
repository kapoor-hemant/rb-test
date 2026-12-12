export interface ApiResponse {
  status: number;
  body: unknown;
}

export async function request(
  path: string,
  init?: RequestInit,
): Promise<ApiResponse> {
  try {
    const response = await fetch(path, init);
    let body: unknown = null;
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      try {
        body = await response.json();
      } catch {
        body = null;
      }
    } else {
      try {
        const text = await response.text();
        try {
          body = JSON.parse(text);
        } catch {
          body = text;
        }
      } catch {
        body = null;
      }
    }
    return { status: response.status, body };
  } catch {
    throw new Error("Could not reach the dispatch server");
  }
}
