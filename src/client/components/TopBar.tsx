import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import {
  ActionIcon,
  Button,
  Group,
  Kbd,
  NativeSelect,
  SegmentedControl,
  Stack,
  Text,
  TextInput,
  Title,
  VisuallyHidden,
} from "@mantine/core";
import {
  IconArrowDown,
  IconArrowUp,
  IconCheck,
  IconLayoutGrid,
  IconList,
  IconMenu2,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconX,
} from "@tabler/icons-react";
import type { Status } from "../../shared/types.ts";
import { useBrowse } from "../browse-context.tsx";
import { GAME_SORT_OPTIONS } from "../browse.ts";
import { usePageHeadingValue } from "../page-heading.tsx";
import { useRefresh } from "../refresh-context.tsx";

export interface TopBarProps {
  status: Status | null;
  sidebarOpen: boolean;
  onOpenSidebar(): void;
  onRetryStatus(): void;
}

/** Every route that renders the Smart Collection editor, including `/smart/new`. */
export function isEditorPath(pathname: string): boolean {
  return pathname === "/smart/new" || pathname.startsWith("/smart/");
}

export function breadcrumbFor(pathname: string): { kicker: string; title: string } {
  if (pathname === "/") {
    return { kicker: "Library", title: "All games" };
  }
  if (pathname === "/installed") {
    return { kicker: "Library", title: "Installed" };
  }
  if (isEditorPath(pathname)) {
    return {
      kicker: "Smart collections",
      title: pathname === "/smart/new" ? "New collection" : "Smart Collection",
    };
  }
  if (pathname.startsWith("/steam/")) {
    return { kicker: "Steam collections", title: "Steam Collection" };
  }
  if (pathname === "/errors") {
    return { kicker: "Refresh", title: "Refresh errors" };
  }
  if (pathname.startsWith("/games/")) {
    return { kicker: "Library", title: "Game detail" };
  }
  if (pathname === "/onboarding") {
    return { kicker: "Setup", title: "First run" };
  }
  if (pathname === "/settings") {
    return { kicker: "Configuration", title: "Settings" };
  }
  return { kicker: "steam-cat", title: "Not found" };
}

export function TopBar({ status, sidebarOpen, onOpenSidebar, onRetryStatus }: TopBarProps) {
  const location = useLocation();
  const inEditor = isEditorPath(location.pathname);
  const pathBreadcrumb = breadcrumbFor(location.pathname);
  // The route owns the heading when it knows more than the path does (the
  // editor's collection name and live counts); the provider scopes it to the
  // current route, so the path fallback only covers routes that publish none.
  const pageHeading = usePageHeadingValue();
  const title = pageHeading?.title ?? pathBreadcrumb.title;
  const subtitle =
    pageHeading?.subtitle ??
    (location.pathname === "/onboarding"
      ? "Steam folder, Account, key, and scan"
      : `${status?.library.gameCount ?? 0} games`);
  const {
    viewKind,
    layout,
    setLayout,
    search,
    setSearch,
    clearSearch,
    sort,
    setSort,
    order,
    toggleOrder,
    installedOnly,
    setInstalledOnly,
  } = useBrowse();
  const [draft, setDraft] = useState(search);
  const searchRef = useRef<HTMLInputElement>(null);
  const { isRunning, startFetch } = useRefresh();

  useEffect(() => {
    setDraft(search);
  }, [search]);

  useEffect(() => {
    if (draft === search) {
      return;
    }
    const timer = window.setTimeout(() => {
      setSearch(draft);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [draft, search, setSearch]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select" || target?.isContentEditable) {
        return;
      }
      event.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const installedPressed = viewKind === "installed" || installedOnly;
  // Search maps to `?q=` on the Library views only; the editor, Steam
  // Collections, /errors, onboarding, and settings have no search result list.
  const searchEnabled = location.pathname === "/" || location.pathname === "/installed";

  return (
    <header className="topbar">
      <ActionIcon
        className="icon-button mobile-menu"
        variant="subtle"
        aria-label="Open navigation"
        aria-controls="sidebar"
        aria-expanded={sidebarOpen}
        onClick={onOpenSidebar}
      >
        <IconMenu2 size={18} aria-hidden="true" />
      </ActionIcon>

      <Stack className="crumb" gap={0} miw={0}>
        <Text size="xs" fw={700} tt="uppercase" c="dimmed">
          {pathBreadcrumb.kicker}
        </Text>
        <Title order={1} size="h4" fw={700} lineClamp={1}>
          {title}
        </Title>
        <Text className="crumb-sub" size="xs" c="dimmed" style={{ whiteSpace: "nowrap" }}>
          {subtitle}
        </Text>
      </Stack>

      <Group className="topbar-tools" gap={8} wrap="wrap">
        {searchEnabled && (
          <TextInput
            className="search-wrap"
            ref={searchRef}
            type="search"
            size="sm"
            value={draft}
            placeholder="Search game names"
            aria-label="Search game names"
            autoComplete="off"
            leftSection={<IconSearch size={15} aria-hidden="true" />}
            rightSection={
              draft === "" ? (
                <Kbd aria-hidden="true">/</Kbd>
              ) : (
                <ActionIcon
                  aria-label="Clear search"
                  variant="subtle"
                  size="sm"
                  onClick={() => {
                    setDraft("");
                    clearSearch();
                  }}
                >
                  <IconX size={14} aria-hidden="true" />
                </ActionIcon>
              )
            }
            onChange={(event) => setDraft(event.currentTarget.value)}
          />
        )}

        <NativeSelect
          className="select-wrap"
          aria-label="Sort by"
          size="sm"
          value={sort}
          data={GAME_SORT_OPTIONS.map((option) => ({
            value: option.value,
            label: option.label,
          }))}
          onChange={(event) => setSort(event.currentTarget.value as typeof sort)}
        />

        <ActionIcon
          className="icon-button"
          aria-label={order === "desc" ? "Sort descending" : "Sort ascending"}
          aria-pressed={order === "desc"}
          variant="subtle"
          onClick={toggleOrder}
        >
          {order === "desc" ? (
            <IconArrowDown size={17} aria-hidden="true" />
          ) : (
            <IconArrowUp size={17} aria-hidden="true" />
          )}
        </ActionIcon>

        <Button
          className="toggle-button"
          variant={installedPressed ? "light" : "default"}
          aria-pressed={installedPressed}
          disabled={viewKind === "installed"}
          title={
            viewKind === "installed"
              ? "This view already shows installed Games only."
              : "Show installed Games only"
          }
          leftSection={<IconCheck size={15} aria-hidden="true" />}
          onClick={() => setInstalledOnly(!installedOnly)}
        >
          Installed
        </Button>

        {!inEditor && (
          <SegmentedControl
            className="segmented"
            size="xs"
            value={layout}
            onChange={(value) => {
              if (value === "grid" || value === "table") {
                setLayout(value);
              }
            }}
            aria-label="Layout"
            data={[
              {
                value: "grid",
                label: (
                  <>
                    <IconLayoutGrid size={16} aria-hidden="true" />
                    <VisuallyHidden>Grid view</VisuallyHidden>
                  </>
                ),
              },
              {
                value: "table",
                label: (
                  <>
                    <IconList size={16} aria-hidden="true" />
                    <VisuallyHidden>Table view</VisuallyHidden>
                  </>
                ),
              },
            ]}
          />
        )}

        <Button
          className="primary"
          onClick={() => void startFetch()}
          disabled={isRunning}
          title={isRunning ? "A Refresh is already running." : undefined}
          leftSection={<IconRefresh size={15} aria-hidden="true" />}
        >
          Fetch
        </Button>

        <Button
          variant="default"
          component={Link}
          to="/smart/new"
          leftSection={<IconPlus size={16} aria-hidden="true" />}
        >
          New collection
        </Button>

        {status === null && (
          <Button variant="default" onClick={onRetryStatus}>
            Retry
          </Button>
        )}
      </Group>
    </header>
  );
}
