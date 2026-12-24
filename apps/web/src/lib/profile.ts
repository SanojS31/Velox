import { api, getCsrfToken, toApiError } from "./api";
import type { User } from "./auth-context";

const AVATAR_SIZE = 256;

export async function updateName(name: string): Promise<User> {
  return (
    await api<{ user: User }>("/profile", { method: "PATCH", body: JSON.stringify({ name }) })
  ).user;
}

export async function removeAvatar(): Promise<User> {
  return (await api<{ user: User }>("/profile/avatar", { method: "DELETE" })).user;
}

/**
 * Crops the picture to a centred square and shrinks it to 256 px, so uploads stay small
 * and the server never has to decode large images.
 */
export async function shrinkPicture(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  try {
    const side = Math.min(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = AVATAR_SIZE;
    canvas.height = AVATAR_SIZE;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Your browser cannot resize pictures");
    ctx.drawImage(
      bitmap,
      (bitmap.width - side) / 2,
      (bitmap.height - side) / 2,
      side,
      side,
      0,
      0,
      AVATAR_SIZE,
      AVATAR_SIZE,
    );
    // Browsers that cannot write WebP fall back to PNG, which the server also accepts.
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/webp", 0.9),
    );
    if (!blob) throw new Error("Could not read that picture");
    return blob;
  } finally {
    bitmap.close();
  }
}

export async function uploadAvatar(picture: Blob): Promise<User> {
  const form = new FormData();
  const ext = picture.type === "image/png" ? "png" : picture.type === "image/jpeg" ? "jpg" : "webp";
  form.append("file", picture, `avatar.${ext}`);
  const res = await fetch("/api/v1/profile/avatar", {
    method: "PUT",
    credentials: "include",
    headers: { "x-csrf-token": getCsrfToken() },
    body: form,
  });
  if (!res.ok) throw await toApiError(res);
  return ((await res.json()) as { user: User }).user;
}
