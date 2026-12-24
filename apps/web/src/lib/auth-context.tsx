"use client";

import { createContext, useCallback, useContext, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "./api";

/** Mirrors PublicUser in packages/shared/src/auth.ts. */
export interface User {
  id: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
  isDemo: boolean;
  createdAt: string;
}

interface UserResponse {
  user: User;
}

interface AuthState {
  user: User | null;
  isLoading: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (name: string, email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  /** Replaces the cached user after a profile change. */
  setUser: (user: User) => void;
}

export const ME_KEY = ["auth", "me"] as const;

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();

  const { data: user = null, isLoading } = useQuery<User | null>({
    queryKey: ME_KEY,
    queryFn: async () => {
      try {
        return (await api<UserResponse>("/auth/me")).user;
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) return null;
        throw err;
      }
    },
    retry: false,
    staleTime: 5 * 60_000,
  });

  const setUser = useCallback((next: User) => qc.setQueryData(ME_KEY, next), [qc]);

  const loginMutation = useMutation({
    mutationFn: (vars: { email: string; password: string }) =>
      api<UserResponse>("/auth/login", { method: "POST", body: JSON.stringify(vars) }),
    onSuccess: (data) => setUser(data.user),
  });

  const registerMutation = useMutation({
    mutationFn: (vars: { name?: string; email: string; password: string }) =>
      api<UserResponse>("/auth/register", { method: "POST", body: JSON.stringify(vars) }),
    onSuccess: (data) => setUser(data.user),
  });

  const logoutMutation = useMutation({
    mutationFn: () => api<void>("/auth/logout", { method: "POST" }),
    onSuccess: () => {
      qc.setQueryData(ME_KEY, null);
      qc.clear();
    },
  });

  const login = useCallback(
    async (email: string, password: string) => {
      await loginMutation.mutateAsync({ email, password });
    },
    [loginMutation],
  );

  const register = useCallback(
    async (name: string, email: string, password: string) => {
      const trimmed = name.trim();
      await registerMutation.mutateAsync({
        email,
        password,
        ...(trimmed ? { name: trimmed } : {}),
      });
    },
    [registerMutation],
  );

  const logout = useCallback(async () => {
    await logoutMutation.mutateAsync();
  }, [logoutMutation]);

  return (
    <AuthContext.Provider value={{ user, isLoading, login, register, logout, setUser }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
