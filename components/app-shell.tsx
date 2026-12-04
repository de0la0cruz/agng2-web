"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";

import { api, withStoredSourceSelection } from "../lib/client-api";
import type { MockStoreSnapshot } from "../lib/mock-store";

const navigation = [
  { href: "/corpus", label: "Corpus", icon: "⌘" },
  { href: "/chat", label: "Chat", icon: "◌" },
  { href: "/synthesize", label: "Synthesize", icon: "◇" },
  { href: "/owner-console/agng2", label: "Owner Console", icon: "◎" },
  { href: "/runs", label: "Runs", icon: "↻" },
  { href: "/handshake-ops", label: "Handshake Ops", icon: "⇆" },
  { href: "/cloud-control", label: "Cloud Control", icon: "⇄" },
  { href: "/settings", label: "Settings", icon: "⚙" },
] as const;

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [state, setState] = useState<MockStoreSnapshot | null>(null);

  useEffect(() => {
    let active = true;
    api<MockStoreSnapshot>("/api/state")
      .then((value) => {
        if (active) setState(withStoredSourceSelection(value));
      })
      .catch(() => router.replace("/sign-in"));
    return () => {
      active = false;
    };
  }, [pathname, router]);

  const selectedCount = state?.documents.filter((document) => document.selected).length ?? 0;
  const activeLabel =
    navigation.find((item) => pathname.startsWith(item.href))?.label ?? "Workspace";

  async function signOut(): Promise<void> {
    const runtime = await api<{ mockExternalServices: boolean }>("/api/runtime");
    if (runtime.mockExternalServices) {
      await api<{ authenticated: boolean }>("/api/session/mock", { method: "DELETE" });
    } else {
      await fetch("/api/auth/sign-out", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
    }
    router.replace("/sign-in");
    router.refresh();
  }

  return (
    <div className="app-shell">
      <aside className="sidebar" aria-label="Primary navigation">
        <div className="wordmark">
          <div className="mark" aria-hidden="true">
            AG:NG
          </div>
          <div>
            <strong>Corpus Architect</strong>
            <small>Source-grounded studio</small>
          </div>
        </div>
        <div className="nav-label">Workspace</div>
        <nav className="nav-list">
          {navigation.map((item) => (
            <Link
              className="nav-link"
              href={item.href}
              key={item.href}
              aria-current={pathname.startsWith(item.href) ? "page" : undefined}
            >
              <span className="nav-icon" aria-hidden="true">
                {item.icon}
              </span>
              <span>{item.label}</span>
            </Link>
          ))}
        </nav>
        <div className="connection-card" aria-live="polite">
          <div className="status-row">
            <span className={`status-dot ${state?.connected ? "live" : ""}`} aria-hidden="true" />
            <span>{state?.connected ? "Dropbox connected" : "Dropbox disconnected"}</span>
          </div>
          <small>
            {state?.connected
              ? `${state.documents.filter((document) => document.status === "searchable").length} searchable revisions`
              : "Connect from Corpus to begin"}
          </small>
        </div>
        <button className="button secondary" type="button" onClick={() => void signOut()}>
          Sign out
        </button>
      </aside>
      <main className="main-shell">
        <header className="topbar">
          <div className="topbar-path">Private workspace&nbsp; / &nbsp;{activeLabel}</div>
          <div className="source-chip" aria-label={`${selectedCount} authorized sources`}>
            <span aria-hidden="true">▣</span>
            {selectedCount} authorized source{selectedCount === 1 ? "" : "s"}
          </div>
        </header>
        {children}
      </main>
    </div>
  );
}
