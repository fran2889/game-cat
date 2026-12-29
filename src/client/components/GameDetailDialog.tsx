import { useEffect, useRef, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import {
  ActionIcon,
  Alert,
  Anchor,
  Badge,
  Box,
  Button,
  Drawer,
  Group,
  ScrollArea,
  Skeleton,
  Stack,
  Text,
  Title,
  VisuallyHidden,
} from "@mantine/core";
import {
  IconCheck,
  IconInfoCircle,
  IconPlayerPlay,
  IconShoppingCart,
  IconX,
} from "@tabler/icons-react";
import type { GameDetail, ReviewTone } from "../../shared/types.ts";
import { ApiError, gameDetailQueryOptions } from "../api.ts";
import { useBrowse } from "../browse-context.tsx";
import {
  dash,
  formatBytes,
  formatCount,
  formatDate,
  formatHltbTime,
  formatLastPlayed,
  formatPlaytime,
  formatTimestamp,
  ownershipHint,
  ownershipLabel,
  platformLabels,
  reviewAvailabilityLabel,
  reviewColor,
  reviewScoreLabel,
  reviewTone,
} from "../format.ts";
import { GameCover } from "./GameCover.tsx";
import { useToast } from "./ToastProvider.tsx";

export interface DetailBackground {
  pathname: string;
  search: string;
  hash: string;
}

export interface GameDetailDialogProps {
  appId: string;
  background: DetailBackground;
}

type LoadState =
  | { kind: "loading" }
  | { kind: "ready"; detail: GameDetail }
  | { kind: "not_found" }
  | { kind: "error"; message: string };

function sourceStatusLabel(
  source: "tags" | "store" | "review",
  status: string,
  detail: GameDetail,
): string {
  if (source === "store" && status === "unavailable") {
    return "Not available on the store";
  }
  if (source === "review" && detail.reviewCount === 0) {
    return "No user reviews";
  }
  if (source === "review" && detail.reviewScore === null && status !== "ok") {
    return "Reviews unavailable";
  }
  return status;
}

export function GameDetailDialog({ appId, background }: GameDetailDialogProps) {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const { isSelected, toggleSelected } = useBrowse();
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const parsed = /^\d+$/.test(appId) ? Number.parseInt(appId, 10) : null;
  const appIdValue = parsed !== null && Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  const detailQuery = useQuery({
    ...gameDetailQueryOptions(appIdValue ?? 0),
    enabled: appIdValue !== null,
  });
  const detail = detailQuery.data ?? null;
  const notFound =
    appIdValue === null ||
    (detailQuery.error instanceof ApiError && detailQuery.error.status === 404);
  const failure = detailQuery.error;
  const errorMessage =
    failure === null || (failure instanceof ApiError && failure.status === 404)
      ? null
      : failure instanceof ApiError && failure.status === null
        ? "Cannot reach steam-cat. Is the server still running?"
        : failure.message;
  const state: LoadState = notFound
    ? { kind: "not_found" }
    : errorMessage !== null
      ? { kind: "error", message: errorMessage }
      : detail !== null
        ? { kind: "ready", detail }
        : { kind: "loading" };

  const closeTo = (destination: { pathname: string; search: string; hash: string }) => {
    navigate(
      { pathname: destination.pathname, search: destination.search, hash: destination.hash },
      { replace: true },
    );
  };

  // Mantine's `lockScroll` injects a runtime style sheet through
  // react-remove-scroll, which the CSP blocks (#96). The static class locks the
  // page; the `scrollbar-gutter` rule in styles.css reserves the space the
  // scrollbar gives up, so the shell does not jump when the dialog opens.
  // Declared before focus restoration so the cleanup unlocks the page first.
  useEffect(() => {
    const { body } = document;
    body.classList.add("is-scroll-locked");
    return () => {
      body.classList.remove("is-scroll-locked");
    };
  }, []);

  // Mantine's Drawer owns the focus trap, Escape handling, and overlay click.
  // Focus restoration is explicit here because closing navigates and unmounts
  // the drawer in the same render; capturing the opener keeps the documented
  // "return to the card" behaviour deterministic.
  useEffect(() => {
    restoreFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      const restore = restoreFocusRef.current;
      if (restore !== null && document.contains(restore)) {
        restore.focus();
      }
    };
  }, []);

  const close = () => closeTo(background);

  const installed = detail?.installed === true;
  const selected = appIdValue !== null && isSelected(appIdValue);
  const reviewValue =
    detail === null
      ? "—"
      : (reviewAvailabilityLabel(detail.reviewScore, detail.reviewCount) ??
        reviewScoreLabel(detail.reviewScore));
  const reviewHint =
    detail === null || detail.reviewScore === null ? "" : (detail.reviewTier ?? "");
  const releasedHint =
    detail === null
      ? ""
      : [detail.type, platformLabels(detail.platforms).join(", ")]
          .filter((value) => value !== null && value !== "")
          .join(" · ");
  const diskHint =
    detail?.installed === true ? "On disk" : detail?.installed === false ? "Not on disk" : "";

  return (
    <Drawer.Root
      opened
      onClose={close}
      position="right"
      size={470}
      trapFocus
      closeOnEscape
      returnFocus={false}
      lockScroll={false}
      transitionProps={{ duration: 0 }}
    >
      <Drawer.Overlay backgroundOpacity={0.55} blur={0} />
      <Drawer.Content className="detail-dialog" aria-label={detail?.name ?? "Game detail"}>
        <Drawer.Body p={0} h="100%">
          <Box
            className="detail-panel"
            pos="relative"
            h="100%"
            style={{ display: "flex", flexDirection: "column" }}
          >
            <ActionIcon
              className="detail-close"
              aria-label="Close game detail"
              onClick={close}
              variant="default"
              size="lg"
              pos="absolute"
              top={10}
              right={10}
              style={{ zIndex: 3 }}
            >
              <IconX size={18} aria-hidden="true" />
            </ActionIcon>

            {state.kind === "loading" && (
              <Box
                className="detail-loading"
                aria-busy="true"
                aria-label="Loading game detail"
                p="xl"
                pt={56}
              >
                <Stack gap="sm">
                  <Skeleton height={180} radius="md" />
                  <Skeleton height={12} radius="xl" />
                  <Skeleton height={12} radius="xl" width="55%" />
                </Stack>
              </Box>
            )}

            {state.kind === "not_found" && (
              <Stack className="detail-state" role="status" gap="sm" m="auto" p="xl" maw={420}>
                <Text size="xs" c="gray.5" tt="uppercase" fw={700}>
                  Library
                </Text>
                <Title order={2} id="detail-title">
                  Not found
                </Title>
                <Text c="gray.5">
                  That Game does not exist in this Library. Check the address, or return to it.
                </Text>
                <Group>
                  <Button
                    component={Link}
                    to="/"
                    onClick={(event) => {
                      event.preventDefault();
                      closeTo({ pathname: "/", search: "", hash: "" });
                    }}
                  >
                    Back to Library
                  </Button>
                </Group>
              </Stack>
            )}

            {state.kind === "error" && (
              <Stack className="detail-state" role="alert" gap="sm" m="auto" p="xl" maw={420}>
                <Title order={2} id="detail-title">
                  Cannot load this Game
                </Title>
                <Text c="gray.5">{state.message}</Text>
                <Group>
                  <Button variant="default" onClick={() => void detailQuery.refetch()}>
                    Retry
                  </Button>
                </Group>
              </Stack>
            )}

            {detail !== null && (
              <>
                <ScrollArea
                  className="detail-scroll"
                  style={{ flex: 1, minHeight: 0 }}
                  type="auto"
                  p="md"
                  viewportProps={{
                    tabIndex: 0,
                    role: "region",
                    "aria-label": "Game details",
                  }}
                >
                  <Box className="detail-banner">
                    <GameCover appId={detail.appId} name={detail.name} className="detail-cover" />
                  </Box>

                  <Box mt="sm">
                    <Title order={2} id="detail-title" size="xl">
                      {detail.name}
                    </Title>
                    <Group className="detail-badges" gap={6} mt={6}>
                      <Badge className="badge" color={installed ? "green" : "gray"} variant="light">
                        {detail.installed === true
                          ? "Installed"
                          : detail.installed === false
                            ? "Not installed"
                            : "Install unknown"}
                      </Badge>
                      <Badge
                        className="badge"
                        color={detail.ownershipStatus === "owned" ? "green" : "yellow"}
                        variant="light"
                        tt="none"
                      >
                        {ownershipLabel(detail.ownershipStatus)}
                      </Badge>
                      <Badge className="badge" variant="default" tt="none">
                        App {detail.appId}
                      </Badge>
                    </Group>
                  </Box>

                  <Box className="stat-grid" mt="sm">
                    <Stat
                      label="Playtime"
                      value={formatPlaytime(detail.playtimeMinutes)}
                      hint={
                        detail.playtimeMinutes <= 0
                          ? ""
                          : `${formatCount(detail.playtimeMinutes)} ${
                              detail.playtimeMinutes === 1 ? "minute" : "minutes"
                            }`
                      }
                    />
                    <Stat
                      label="Last played"
                      value={formatLastPlayed(detail.lastPlayedAt)}
                      hint={detail.lastPlayedAt === null ? "" : formatDate(detail.lastPlayedAt)}
                    />
                    <Stat
                      label="Review"
                      value={reviewValue}
                      hint={reviewHint}
                      tone={reviewTone(detail.reviewScore)}
                    />
                    <Stat
                      label="Review count"
                      value={detail.reviewCount === null ? "—" : formatCount(detail.reviewCount)}
                      hint={
                        detail.reviewCount === null
                          ? ""
                          : detail.reviewCount === 0
                            ? "No reviews"
                            : "Steam user reviews"
                      }
                    />
                    <Stat
                      label="Released"
                      value={dash(detail.releaseDateRaw ?? detail.releaseYear)}
                      hint={releasedHint}
                    />
                    <Stat
                      label="Metacritic"
                      value={dash(detail.metacriticScore)}
                      hint={detail.metacriticScore === null ? "" : "Critic score"}
                    />
                    <Stat
                      label="Size on disk"
                      value={formatBytes(detail.sizeOnDiskBytes)}
                      hint={diskHint}
                    />
                    <Stat
                      label="Ownership"
                      value={ownershipLabel(detail.ownershipStatus)}
                      hint={ownershipHint(detail.ownershipStatus)}
                    />
                  </Box>

                  <DetailSection title="How long to beat">
                    {detail.hltb === null ? (
                      <Text c="gray.5" size="sm">
                        No HLTB times yet. Matches come from the bundled snapshot or an explicit
                        live lookup.
                      </Text>
                    ) : (
                      <Stack gap={6}>
                        <Group gap={6}>
                          <Badge
                            className="badge"
                            variant="light"
                            color={hltbConfidenceColor(detail.hltb.confidence)}
                          >
                            {hltbConfidenceLabel(detail.hltb.confidence)}
                          </Badge>
                          {detail.hltb.hltbUrl !== null && (
                            <Anchor
                              href={detail.hltb.hltbUrl}
                              target="_blank"
                              rel="noreferrer"
                              size="xs"
                            >
                              Open on How Long To Beat
                              <VisuallyHidden> ({detail.name})</VisuallyHidden>
                            </Anchor>
                          )}
                        </Group>
                        <Group grow gap="xs">
                          <HltbValue label="Main story" minutes={detail.hltb.mainStoryMinutes} />
                          <HltbValue
                            label="Main + extras"
                            minutes={detail.hltb.mainExtrasMinutes}
                          />
                          <HltbValue
                            label="Completionist"
                            minutes={detail.hltb.completionistMinutes}
                          />
                        </Group>
                      </Stack>
                    )}
                    <Text size="xs" c="gray.5" mt={6}>
                      Times from How Long To Beat, matched from the bundled snapshot or an explicit
                      live lookup. steam-cat does not fetch HLTB automatically.
                    </Text>
                  </DetailSection>

                  <DetailSection title="Developers">
                    <ChipRow values={detail.developers} />
                  </DetailSection>
                  <DetailSection title="Publishers">
                    <ChipRow values={detail.publishers} />
                  </DetailSection>
                  <DetailSection title="Genres and Storefront Categories">
                    <ChipRow values={[...detail.genres, ...detail.categories]} />
                  </DetailSection>

                  <DetailSection title="Tags · SteamSpy votes">
                    {detail.tags.length === 0 ? (
                      <Text c="gray.5" size="sm">
                        No tags yet
                      </Text>
                    ) : (
                      <Group className="tag-row" gap={4}>
                        {detail.tags.map((tag) => (
                          <Badge className="tag-chip" key={tag.name} variant="default">
                            {tag.name}
                            <Text component="span" className="votes" size="xs" c="gray.5">
                              {" "}
                              {formatCount(tag.votes)}
                            </Text>
                          </Badge>
                        ))}
                      </Group>
                    )}
                  </DetailSection>

                  <DetailSection title="Steam Collections">
                    {detail.steamCollections.length === 0 ? (
                      <Text c="gray.5" size="sm">
                        —
                      </Text>
                    ) : (
                      <Group className="chip-row" gap={4}>
                        {detail.steamCollections.map((collection) => (
                          <Badge className="chip" key={collection.id} variant="default" tt="none">
                            {collection.name}
                          </Badge>
                        ))}
                      </Group>
                    )}
                  </DetailSection>

                  <DetailSection title="Metadata status">
                    <Stack className="source-list" gap={4}>
                      {(
                        [
                          [
                            "Tags",
                            "tags",
                            detail.metadata.tagsStatus,
                            detail.metadata.tagsFetchedAt,
                          ],
                          [
                            "Storefront",
                            "store",
                            detail.metadata.storeStatus,
                            detail.metadata.storeFetchedAt,
                          ],
                          [
                            "Reviews",
                            "review",
                            detail.metadata.reviewStatus,
                            detail.metadata.reviewFetchedAt,
                          ],
                        ] as const
                      ).map(([label, source, status, fetchedAt]) => (
                        <Text key={label} component="p" size="sm" c="gray.5">
                          <Text component="span" aria-hidden="true">
                            ●{" "}
                          </Text>
                          <Text component="span" fw={700} c="var(--mantine-color-text)">
                            {label}:
                          </Text>{" "}
                          {sourceStatusLabel(source, status, detail)}
                          {fetchedAt !== null && fetchedAt !== undefined && (
                            <Text component="span" c="gray.5">
                              {" "}
                              · {formatTimestamp(fetchedAt)}
                            </Text>
                          )}
                        </Text>
                      ))}
                    </Stack>
                  </DetailSection>
                </ScrollArea>

                <Alert
                  className="detail-launch-note"
                  variant="light"
                  color="blue"
                  icon={<IconInfoCircle size={16} aria-hidden="true" />}
                  mx="md"
                  my="xs"
                  p="xs"
                >
                  <Text size="xs">
                    Launch opens the game through Steam. steam-cat never writes Steam files; the
                    store link is safe.
                  </Text>
                </Alert>
                <Group className="detail-actions" gap="xs" px="md" py="sm" wrap="wrap" grow>
                  <Button
                    component="a"
                    href={`https://store.steampowered.com/app/${detail.appId}/`}
                    target="_blank"
                    rel="noopener noreferrer"
                    leftSection={<IconShoppingCart size={15} aria-hidden="true" />}
                  >
                    View on Steam Store
                  </Button>
                  <Button
                    variant={selected ? "light" : "default"}
                    aria-pressed={selected}
                    onClick={() => {
                      if (appIdValue !== null) {
                        toggleSelected(appIdValue);
                      }
                    }}
                    leftSection={selected ? <IconCheck size={15} aria-hidden="true" /> : undefined}
                  >
                    Select
                  </Button>
                  {installed ? (
                    <Button
                      component="a"
                      variant="subtle"
                      href={`steam://rungameid/${detail.appId}`}
                      onClick={() => showToast("Opening Steam…")}
                      leftSection={<IconPlayerPlay size={15} aria-hidden="true" />}
                    >
                      Launch
                    </Button>
                  ) : (
                    <Button
                      variant="subtle"
                      disabled
                      title="Install the game in Steam to launch it."
                      leftSection={<IconPlayerPlay size={15} aria-hidden="true" />}
                    >
                      Launch
                    </Button>
                  )}
                </Group>
              </>
            )}
          </Box>
        </Drawer.Body>
      </Drawer.Content>
    </Drawer.Root>
  );
}

function hltbConfidenceLabel(confidence: "exact" | "high" | "medium"): string {
  return confidence === "exact" ? "Exact" : confidence === "high" ? "Likely match" : "Unconfirmed";
}

function hltbConfidenceColor(confidence: "exact" | "high" | "medium"): string {
  return confidence === "exact" ? "green" : confidence === "high" ? "blue" : "yellow";
}

function HltbValue({ label, minutes }: { label: string; minutes: number | null }) {
  return (
    <Box className="stat-cell">
      <Text className="stat-label">{label}</Text>
      <Text className="stat-value">{formatHltbTime(minutes)}</Text>
    </Box>
  );
}

function Stat({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: ReviewTone;
}) {
  return (
    <Box className="stat-cell">
      <Text className="stat-label">{label}</Text>
      <Text className="stat-value" c={tone === undefined ? undefined : reviewColor(tone)}>
        <Text component="span">{value}</Text>
        {hint !== undefined && hint !== "" && (
          <Text component="span" className="stat-hint">
            {` ${hint}`}
          </Text>
        )}
      </Text>
    </Box>
  );
}

function DetailSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Stack className="detail-section" gap={6} mt="md">
      <Title order={3} size="xs" c="gray.5" tt="uppercase">
        {title}
      </Title>
      {children}
    </Stack>
  );
}

function ChipRow({ values }: { values: string[] }) {
  if (values.length === 0) {
    return (
      <Text c="gray.5" size="sm">
        —
      </Text>
    );
  }
  return (
    <Group className="chip-row" gap={4}>
      {values.map((value) => (
        <Badge className="chip" key={value} variant="default" tt="none">
          {value}
        </Badge>
      ))}
    </Group>
  );
}
