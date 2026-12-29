import { useEffect, useRef, useState } from "react";
import { Outlet } from "react-router-dom";
import { Alert, Button, Group, Text } from "@mantine/core";
import type { Config, Status } from "../../shared/types.ts";
import { RefreshProvider } from "../refresh-context.tsx";
import { SmartCollectionsProvider } from "../smart-collections-context.tsx";
import { PageHeadingProvider } from "../page-heading.tsx";
import type { ShellContext } from "../shell-context.ts";
import { RefreshBanner } from "./RefreshBanner.tsx";
import { Sidebar } from "./Sidebar.tsx";
import { TopBar } from "./TopBar.tsx";

export interface AppShellProps {
  status: Status | null;
  config: Config | null;
  error: string | null;
  reloadStatus(): void;
  reloadConfig(): void;
  applyConfig(config: Config): void;
  applyStatus(status: Status): void;
}

export function AppShell({
  status,
  config,
  error,
  reloadStatus,
  reloadConfig,
  applyConfig,
  applyStatus,
}: AppShellProps) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const drawerWasOpen = useRef(false);

  useEffect(() => {
    document.title = "steam-cat";
  }, []);

  // Move focus into the mobile drawer when it opens, and back to the menu
  // button when it closes. The closed drawer is `visibility: hidden`, so its
  // links are not in the Tab order.
  useEffect(() => {
    let frame = 0;
    if (sidebarOpen) {
      drawerWasOpen.current = true;
      // Wait one frame so the drawer's `visibility` change has applied before
      // moving focus into it.
      frame = window.requestAnimationFrame(() => {
        document.querySelector<HTMLElement>("#sidebar .sidebar-close")?.focus();
      });
    } else if (drawerWasOpen.current) {
      drawerWasOpen.current = false;
      frame = window.requestAnimationFrame(() => {
        document.querySelector<HTMLElement>(".mobile-menu")?.focus();
      });
    }
    return () => window.cancelAnimationFrame(frame);
  }, [sidebarOpen]);

  useEffect(() => {
    if (!sidebarOpen) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        setSidebarOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [sidebarOpen]);

  const context: ShellContext = {
    status,
    config,
    error,
    reloadStatus,
    reloadConfig,
    applyConfig,
    applyStatus,
  };

  return (
    <RefreshProvider status={status} applyStatus={applyStatus}>
      <SmartCollectionsProvider>
        <PageHeadingProvider>
          <div className="app">
            <a className="skip-link" href="#content">
              Skip to content
            </a>

            <div
              className={`sidebar-scrim${sidebarOpen ? " is-open" : ""}`}
              aria-hidden="true"
              onClick={() => setSidebarOpen(false)}
            />

            <Sidebar
              status={status}
              open={sidebarOpen}
              onClose={() => setSidebarOpen(false)}
              onRetryStatus={reloadStatus}
            />

            <div className="workspace">
              <TopBar
                sidebarOpen={sidebarOpen}
                onOpenSidebar={() => setSidebarOpen(true)}
                status={status}
                onRetryStatus={reloadStatus}
              />
              <main id="content" tabIndex={-1}>
                <RefreshBanner />
                {error !== null && (
                  <Alert
                    className="banner banner-error"
                    color="red"
                    variant="light"
                    role="alert"
                    title="Cannot reach steam-cat. Is the server still running?"
                    mb="md"
                  >
                    <Group gap="sm" justify="space-between" wrap="wrap">
                      <Text size="sm">{error}</Text>
                      <Button variant="default" onClick={reloadStatus}>
                        Retry connection
                      </Button>
                    </Group>
                  </Alert>
                )}
                <Outlet context={context} />
              </main>
            </div>
          </div>
        </PageHeadingProvider>
      </SmartCollectionsProvider>
    </RefreshProvider>
  );
}
