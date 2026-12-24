export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Reads the API's `{ error: { code, message } }` body into an ApiError. */
export async function toApiError(res: Response): Promise<ApiError> {
  const body = (await res.json().catch(() => ({}))) as {
    error?: { code?: string; message?: string };
    message?: string;
  };
  return new ApiError(
    res.status,
    body.error?.message ?? body.message ?? res.statusText,
    body.error?.code,
  );
}

export function getCsrfToken(): string {
  if (typeof document === "undefined") return "";
  const match = document.cookie.match(/(?:^|;\s*)dm_csrf=([^;]*)/);
  return match?.[1] ?? "";
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/v1${path}`, {
    credentials: "include",
    ...init,
    headers: {
      "Content-Type": "application/json",
      "x-csrf-token": getCsrfToken(),
      ...init?.headers,
    },
  });

  if (!res.ok) throw await toApiError(res);

  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}
