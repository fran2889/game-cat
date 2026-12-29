import { writeFileSync } from "node:fs";
import type { MetadataSource, MetadataSourceOutcome } from "../../src/server/refresh/sources.ts";
import type { SteamOwnershipSource } from "../../src/server/steam/ownership.ts";

/**
 * Test-only refresh seams used by the desktop E2E and packaged smoke tests.
 * Production leaves both environment variables unset and uses the real
 * Metadata and ownership adapters.
 */
export const HANG_METADATA_ENV = "STEAM_CAT_DESKTOP_TEST_HANG_METADATA";
export const OFFLINE_REFRESH_ENV = "STEAM_CAT_DESKTOP_TEST_OFFLINE_REFRESH";

/**
 * Deterministic offline Metadata source: one Game completes with a settled
 * miss, then the next writes the marker file and waits for the shutdown abort.
 * Keeps interruption/recovery E2E offline with the real Refresh engine.
 */
export function createHangingMetadataSource(markerPath: string): MetadataSource {
  let completedAppId: number | null = null;
  return {
    name: "steamspy",
    async fetch(context): Promise<MetadataSourceOutcome> {
      if (completedAppId === null) {
        completedAppId = context.game.appId;
        context.db
          .prepare(
            `INSERT OR REPLACE INTO steamspy_appdetails
               (app_id, tags_status, tags_fetched_at, updated_at)
             VALUES (?, 'missing', ?, ?)`,
          )
          .run(context.game.appId, context.now, context.now);
        return { kind: "missing" };
      }
      writeFileSync(
        markerPath,
        `${JSON.stringify({ completedAppId, hangingAppId: context.game.appId })}\n`,
        { mode: 0o600 },
      );
      if (context.signal?.aborted === true) {
        return { kind: "error", message: "interrupted by desktop test seam" };
      }
      return await new Promise<MetadataSourceOutcome>((resolveOutcome) => {
        const finish = (): void =>
          resolveOutcome({ kind: "error", message: "interrupted by desktop test seam" });
        context.signal?.addEventListener("abort", finish, { once: true });
      });
    },
  };
}

/** Offline Metadata adapters so onboarding and Fetch flows make no network calls. */
export function createOfflineMetadataSources(): MetadataSource[] {
  return (["steamspy", "storefront", "steam_reviews"] as const).map((name) => ({
    name,
    async fetch(): Promise<MetadataSourceOutcome> {
      return { kind: "ok" };
    },
  }));
}

export function createOfflineOwnershipSource(): SteamOwnershipSource {
  return {
    async fetchOwnedGames() {
      return { kind: "empty", gameCount: 0, games: [] };
    },
  };
}

export interface TestRefreshSeams {
  readonly metadataSources?: readonly MetadataSource[];
  readonly ownershipSource?: SteamOwnershipSource;
}

export function resolveTestRefreshSeams(env: NodeJS.ProcessEnv): TestRefreshSeams {
  const hangMarker = env[HANG_METADATA_ENV];
  if (hangMarker !== undefined && hangMarker.trim() !== "") {
    return { metadataSources: [createHangingMetadataSource(hangMarker)] };
  }
  if (env[OFFLINE_REFRESH_ENV] === "1") {
    return {
      metadataSources: createOfflineMetadataSources(),
      ownershipSource: createOfflineOwnershipSource(),
    };
  }
  return {};
}
