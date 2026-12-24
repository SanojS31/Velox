"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import { LogOut, UserRound } from "lucide-react";
import { useAuth } from "@/lib/auth-context";
import { Avatar } from "./avatar";
import { EditProfileModal } from "./edit-profile-modal";

/** The signed-in user's picture, with a menu to edit the profile or sign out. */
export function UserMenu() {
  const { user, logout } = useAuth();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onPointer(e: PointerEvent) {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!user) return null;

  async function handleLogout() {
    setOpen(false);
    await logout();
    router.replace("/login");
  }

  const item =
    "flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-neutral-700 transition-colors duration-150 hover:bg-neutral-100 hover:text-neutral-950";

  return (
    <div ref={root} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Account menu"
        title={user.name ?? user.email}
        className="flex cursor-pointer rounded-full transition-opacity duration-150 hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-950"
      >
        <Avatar user={user} size={32} />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            role="menu"
            initial={{ opacity: 0, y: -4, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.98 }}
            transition={{ duration: 0.12 }}
            className="absolute top-full right-0 z-40 mt-2 w-64 origin-top-right rounded-xl border border-neutral-200 bg-white/90 p-1.5 backdrop-blur-md"
          >
            <div className="flex items-center gap-3 px-2.5 py-2">
              <Avatar user={user} size={36} />
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-neutral-950">
                  {user.name ?? "No name yet"}
                </p>
                <p className="truncate text-xs text-neutral-500">{user.email}</p>
              </div>
            </div>
            {user.isDemo && (
              <p className="mx-2.5 mb-1 rounded-md border border-neutral-200 px-2 py-1 text-[11px] text-neutral-500">
                Shared demo account
              </p>
            )}
            <div className="my-1 h-px bg-neutral-200" />
            <button
              type="button"
              role="menuitem"
              className={item}
              onClick={() => {
                setOpen(false);
                setEditing(true);
              }}
            >
              <UserRound size={16} strokeWidth={1.75} aria-hidden />
              Edit profile
            </button>
            <button type="button" role="menuitem" className={item} onClick={handleLogout}>
              <LogOut size={16} strokeWidth={1.75} aria-hidden />
              Log out
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      <EditProfileModal isOpen={editing} onClose={() => setEditing(false)} />
    </div>
  );
}
