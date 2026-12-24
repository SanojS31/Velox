"use client";

import { useState } from "react";
import type { User } from "@/lib/auth-context";

/** First letter of the name, or of the email when there is no name. */
export function initialOf(user: Pick<User, "name" | "email">): string {
  const source = user.name?.trim() || user.email;
  return (Array.from(source)[0] ?? "?").toUpperCase();
}

interface AvatarProps {
  user: Pick<User, "name" | "email" | "avatarUrl">;
  size?: number;
  /** A picture chosen but not saved yet. */
  previewUrl?: string | null;
}

export function Avatar({ user, size = 32, previewUrl }: AvatarProps) {
  const src = previewUrl ?? user.avatarUrl;
  const [failed, setFailed] = useState<string | null>(null);
  const showImage = Boolean(src) && failed !== src;

  return (
    <span
      className="inline-flex shrink-0 select-none items-center justify-center overflow-hidden rounded-full border border-neutral-200 bg-neutral-950 font-medium text-white"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.42) }}
      aria-hidden
    >
      {showImage ? (
        <img
          src={src!}
          alt=""
          width={size}
          height={size}
          className="h-full w-full object-cover"
          onError={() => setFailed(src!)}
        />
      ) : (
        initialOf(user)
      )}
    </span>
  );
}
