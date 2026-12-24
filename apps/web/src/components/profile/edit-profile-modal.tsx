"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { Lock } from "lucide-react";
import { useAuth, type User } from "@/lib/auth-context";
import { ApiError } from "@/lib/api";
import { removeAvatar, shrinkPicture, updateName, uploadAvatar } from "@/lib/profile";
import { Input } from "@/components/ui/input";
import { Avatar } from "./avatar";

const NAME_MAX = 60;
const ACCEPT = "image/png,image/jpeg,image/webp";
/** Pictures are shrunk before upload, so this only stops huge files from being decoded at all. */
const SOURCE_MAX_BYTES = 15 * 1024 * 1024;

interface EditProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function EditProfileModal({ isOpen, onClose }: EditProfileModalProps) {
  const { user } = useAuth();
  return createPortal(
    <AnimatePresence>
      {isOpen && user && <ProfileForm key={user.id} user={user} onClose={onClose} />}
    </AnimatePresence>,
    document.body,
  );
}

function ProfileForm({ user, onClose }: { user: User; onClose: () => void }) {
  const { setUser } = useAuth();
  const [name, setName] = useState(user.name ?? "");
  const [picture, setPicture] = useState<Blob | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [removePicture, setRemovePicture] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const locked = user.isDemo;

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape" && !saving) onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, saving]);

  useEffect(
    () => () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    },
    [previewUrl],
  );

  async function choosePicture(file: File | undefined) {
    if (!file) return;
    setError("");
    if (!ACCEPT.split(",").includes(file.type)) {
      setError("Use a PNG, JPEG or WebP picture.");
      return;
    }
    if (file.size > SOURCE_MAX_BYTES) {
      setError("That picture is too large. Try one under 15 MB.");
      return;
    }
    try {
      const small = await shrinkPicture(file);
      setPicture(small);
      setRemovePicture(false);
      setPreviewUrl(URL.createObjectURL(small));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read that picture.");
    }
  }

  function clearPicture() {
    setPicture(null);
    setPreviewUrl(null);
    setRemovePicture(Boolean(user.avatarUrl));
  }

  const trimmed = name.trim();
  const nameChanged = trimmed !== (user.name ?? "");
  const dirty = nameChanged || picture !== null || removePicture;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (locked || !dirty || saving) return;
    if (nameChanged && !trimmed) {
      setError("Name cannot be empty.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      let next = user;
      if (picture) next = await uploadAvatar(picture);
      else if (removePicture) next = await removeAvatar();
      if (nameChanged) next = await updateName(trimmed);
      setUser(next);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save your profile.");
    } finally {
      setSaving(false);
    }
  }

  const shown = removePicture ? { ...user, avatarUrl: null } : user;

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.15 }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/20 backdrop-blur-sm"
      onClick={() => !saving && onClose()}
    >
      <motion.form
        initial={{ opacity: 0, scale: 0.95 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.95 }}
        transition={{ duration: 0.15 }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-profile-title"
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="mx-4 w-full max-w-sm rounded-xl border border-neutral-200 bg-white p-6"
      >
        <h3
          id="edit-profile-title"
          className="text-base font-semibold tracking-tight text-neutral-950"
        >
          Edit profile
        </h3>

        {locked && (
          <p className="mt-3 flex items-start gap-2 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs text-neutral-600">
            <Lock size={14} strokeWidth={1.75} className="mt-px shrink-0" aria-hidden />
            This is the shared demo account, so its name and picture cannot be changed. Create your
            own account to try this.
          </p>
        )}

        <div className="mt-5 flex items-center gap-4">
          <Avatar user={shown} size={64} previewUrl={previewUrl} />
          <div className="flex flex-col items-start gap-1.5">
            <button
              type="button"
              disabled={locked || saving}
              onClick={() => fileInput.current?.click()}
              className="h-8 cursor-pointer rounded-lg border border-neutral-200 px-3 text-xs font-medium text-neutral-950 transition-colors duration-150 hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {shown.avatarUrl || previewUrl ? "Change picture" : "Upload picture"}
            </button>
            {(shown.avatarUrl || previewUrl) && (
              <button
                type="button"
                disabled={locked || saving}
                onClick={clearPicture}
                className="cursor-pointer text-xs text-neutral-500 underline-offset-4 hover:text-neutral-950 hover:underline disabled:cursor-not-allowed disabled:opacity-50"
              >
                Remove picture
              </button>
            )}
            <input
              ref={fileInput}
              type="file"
              accept={ACCEPT}
              className="hidden"
              onChange={(e) => {
                void choosePicture(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </div>
        </div>

        <div className="mt-5">
          <Input
            label="Name"
            value={name}
            maxLength={NAME_MAX}
            disabled={locked || saving}
            onChange={(e) => setName(e.target.value)}
            placeholder="Your name"
            autoComplete="name"
          />
          <p className="mt-2 text-xs text-neutral-500">{user.email}</p>
        </div>

        {error && (
          <p role="alert" className="mt-4 text-sm text-danger">
            {error}
          </p>
        )}

        <div className="mt-6 flex justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="cursor-pointer rounded-lg border border-neutral-950 bg-white px-4 py-2 text-sm font-medium text-neutral-950 transition-colors duration-150 hover:bg-neutral-50 disabled:opacity-50"
          >
            {locked ? "Close" : "Cancel"}
          </button>
          {!locked && (
            <button
              type="submit"
              disabled={!dirty || saving}
              className="cursor-pointer rounded-lg bg-neutral-950 px-4 py-2 text-sm font-medium text-white transition-colors duration-150 hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {saving ? "Saving…" : "Save"}
            </button>
          )}
        </div>
      </motion.form>
    </motion.div>
  );
}
