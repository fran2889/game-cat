# Use the Steam Web API for the full library roster

## Status

Accepted (2026-11-13). Supersedes the original [map issue, #1](https://github.com/fran2889/steam-cat/issues/1)
note that local Steam files are the sole source of library data.

## Context

Issue #1 originally made local Steam files the source of truth for the Library. Local files only
reveal installed Games, Games with playtime, and Steam Collection members; they do not enumerate
every owned Game. The v1 MVP requires the full game list, so local evidence alone cannot supply
the roster.

## Decision

Use `IPlayerService/GetOwnedGames/v1` with a user-supplied Steam Web API key and the selected
account's SteamID64 to establish the ownership roster. Local Steam files remain the source of
truth for installed state, playtime, last played, and Steam Collections. steam-cat stores the
union, marks each Game `owned`, `local_only`, or `unknown`, and degrades to local evidence when
the API is unavailable. The key is server-side configuration and never enters SQLite, API
responses, or logs.

## Consequences

- First run needs a Web API key and the selected account's SteamID64; the key need not belong to
  that account. A profile with private game details can return an empty roster, which is treated
  as inconclusive rather than an empty Library.
- v1 binds a data directory to one SteamID64. Switching accounts requires a new data directory;
  the app refuses to reuse a database bound to a different account.
- steam-cat now depends on a public Valve endpoint whose parameters and rate limits are not fully
  documented. Ownership is one request per refresh, so the operational risk is small.
- The Library can contain Games that are not installed, not played, and not in any Steam
  Collection, which is the point of the MVP.
- #1's "local files, not the Web API" constraint is superseded for ownership only. v1 is still
  read-only with respect to Steam files.
