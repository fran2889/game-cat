import {
  Anchor,
  Box,
  Checkbox,
  Paper,
  Table,
  Text,
  UnstyledButton,
  VisuallyHidden,
} from "@mantine/core";
import { IconArrowUp } from "@tabler/icons-react";
import { Link, useLocation } from "react-router-dom";
import type { GameSummary } from "../../shared/types.ts";
import type { TableSortField } from "../browse.ts";
import { useBrowse } from "../browse-context.tsx";
import { shownSelection } from "../selection.ts";
import {
  formatHltbTime,
  formatLastPlayed,
  formatPlaytime,
  initialsFor,
  ownershipLabel,
  reviewColor,
  reviewScoreLabel,
  reviewSummaryLabel,
  reviewTone,
} from "../format.ts";

export interface GameTableProps {
  games: GameSummary[];
}

/** The prototype's column header: title case in the source, uppercase render. */
function HeaderLabel({ children }: { children: string }) {
  return (
    <Text className="th-label" component="span" size="xs" tt="uppercase" c="dimmed" fw={600}>
      {children}
    </Text>
  );
}

/** The table shared by the Library and Steam Collection views. */
export function GameTable({ games }: GameTableProps) {
  const location = useLocation();
  const { sort, order, applyTableSort, isSelected, toggleSelected, selectShown, clearShown } =
    useBrowse();
  const state = shownSelection(games, isSelected);

  const sortableHeader = (label: string, field: TableSortField) => {
    const active = sort === field;
    const ariaSort = active ? (order === "asc" ? "ascending" : "descending") : "none";
    return (
      <Table.Th scope="col" aria-sort={ariaSort} key={field}>
        <UnstyledButton
          className="th-sort"
          onClick={() => applyTableSort(field)}
          aria-label={`Sort by ${label}${active ? (order === "asc" ? " descending" : " ascending") : ""}`}
        >
          <HeaderLabel>{label}</HeaderLabel>
          {active && (
            <IconArrowUp
              className={`th-arrow${order === "desc" ? " is-desc" : ""}`}
              size={12}
              aria-hidden="true"
            />
          )}
        </UnstyledButton>
      </Table.Th>
    );
  };

  const staticHeader = (label: string) => (
    <Table.Th scope="col" key={label}>
      <HeaderLabel>{label}</HeaderLabel>
    </Table.Th>
  );

  const toggleAll = () => {
    if (state.all) {
      clearShown(state.appIds);
    } else {
      selectShown(state.appIds);
    }
  };

  return (
    <Paper className="table-card" withBorder radius="md">
      <Table.ScrollContainer className="table-wrap" minWidth={930} type="native">
        <Table
          className="game-table"
          verticalSpacing="sm"
          horizontalSpacing="md"
          highlightOnHover
          stickyHeader
        >
          <Table.Thead>
            <Table.Tr>
              <Table.Th scope="col" w={48}>
                <Checkbox
                  size="xs"
                  checked={state.all}
                  indeterminate={state.some}
                  onChange={toggleAll}
                  aria-label="Select all shown games"
                />
              </Table.Th>
              {sortableHeader("Game", "name")}
              {staticHeader("Installed")}
              {sortableHeader("Playtime", "playtime")}
              {sortableHeader("Last played", "lastPlayed")}
              {sortableHeader("HLTB main", "hltbMain")}
              {staticHeader("Review")}
              {sortableHeader("Released", "releaseYear")}
              {staticHeader("Tags")}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {games.map((game) => {
              const selected = isSelected(game.appId);
              const tags = game.tags.slice(0, 3).map((tag) => tag.name);
              const reviewSummary = reviewSummaryLabel(
                game.reviewScore,
                game.reviewTier,
                game.reviewCount,
              );
              return (
                <Table.Tr
                  key={game.appId}
                  className={selected ? "is-selected" : undefined}
                  style={
                    selected
                      ? {
                          backgroundColor:
                            "color-mix(in srgb, var(--mantine-primary-color-filled) 6%, transparent)",
                        }
                      : undefined
                  }
                >
                  <Table.Td>
                    <Checkbox
                      size="xs"
                      checked={selected}
                      onChange={() => toggleSelected(game.appId)}
                      aria-label={`Select ${game.name}`}
                    />
                  </Table.Td>
                  <Table.Td>
                    <Anchor
                      component={Link}
                      to={{ pathname: `/games/${game.appId}`, search: location.search }}
                      state={{ backgroundLocation: location }}
                      miw={190}
                      c="inherit"
                      underline="never"
                      display="flex"
                      style={{ alignItems: "center", gap: 9, flexWrap: "nowrap" }}
                    >
                      <Box className="table-thumb" aria-hidden="true">
                        {initialsFor(game.name)}
                      </Box>
                      <Box miw={0}>
                        <Text component="span" display="block" fw={600} truncate>
                          {game.name}
                        </Text>
                        {game.ownershipStatus !== "owned" && (
                          <Text component="span" display="block" size="xs" c="dimmed">
                            {ownershipLabel(game.ownershipStatus)}
                          </Text>
                        )}
                      </Box>
                    </Anchor>
                  </Table.Td>
                  <Table.Td>
                    {game.installed === true ? "Yes" : game.installed === false ? "No" : "—"}
                  </Table.Td>
                  <Table.Td className="mono">{formatPlaytime(game.playtimeMinutes)}</Table.Td>
                  <Table.Td>{formatLastPlayed(game.lastPlayedAt)}</Table.Td>
                  <Table.Td className="mono">
                    {formatHltbTime(game.hltb?.mainStoryMinutes ?? null)}
                  </Table.Td>
                  <Table.Td className="review-cell" c={reviewColor(reviewTone(game.reviewScore))}>
                    <Text
                      component="span"
                      className="review-score"
                      title={reviewSummary}
                      aria-hidden="true"
                    >
                      {reviewScoreLabel(game.reviewScore)}
                    </Text>
                    <VisuallyHidden>{reviewSummary}</VisuallyHidden>
                  </Table.Td>
                  <Table.Td className="mono">{game.releaseYear ?? "—"}</Table.Td>
                  <Table.Td>{tags.length > 0 ? tags.join(", ") : "—"}</Table.Td>
                </Table.Tr>
              );
            })}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
    </Paper>
  );
}
