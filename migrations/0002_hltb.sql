-- v2 HLTB seam: an HLTB Time row, a bundled factual snapshot, and the opt-in live lookup state.
-- No v1 table, column, index, or view is altered; v_games_hltb is additive.

-- One row per Game with HLTB Time. Deliberately not a FK: the row survives Library churn.
CREATE TABLE hltb_times (
    app_id                INTEGER PRIMARY KEY CHECK (app_id > 0),
    hltb_id               INTEGER
                          CHECK (hltb_id IS NULL OR (hltb_id > 0 AND hltb_id <= 2147483647)),
    main_story_minutes    INTEGER
                          CHECK (main_story_minutes IS NULL
                                 OR (main_story_minutes > 0 AND main_story_minutes <= 100000)),
    main_extras_minutes   INTEGER
                          CHECK (main_extras_minutes IS NULL
                                 OR (main_extras_minutes > 0 AND main_extras_minutes <= 100000)),
    completionist_minutes INTEGER
                          CHECK (completionist_minutes IS NULL
                                 OR (completionist_minutes > 0 AND completionist_minutes <= 100000)),
    confidence            TEXT NOT NULL CHECK (confidence IN ('exact', 'high', 'medium')),
    method                TEXT NOT NULL
                          CHECK (method IN ('dataset', 'steam_app_id')),
    created_at            INTEGER NOT NULL,
    updated_at            INTEGER NOT NULL,
    CHECK (
        main_story_minutes IS NOT NULL
        OR main_extras_minutes IS NOT NULL
        OR completionist_minutes IS NOT NULL
    ),
    CHECK (
        (main_story_minutes IS NULL OR main_extras_minutes IS NULL
            OR main_story_minutes <= main_extras_minutes)
        AND (main_extras_minutes IS NULL OR completionist_minutes IS NULL
            OR main_extras_minutes <= completionist_minutes)
        AND (main_story_minutes IS NULL OR completionist_minutes IS NULL
            OR main_story_minutes <= completionist_minutes)
    )
);

CREATE INDEX idx_hltb_confidence ON hltb_times(confidence);
CREATE INDEX idx_hltb_main_story ON hltb_times(main_story_minutes);

-- The bundled snapshot. Only factual estimate data: normalized title key, release year, HLTB id,
-- kind, and three integer-minute estimates. No names, descriptions, or source text.
CREATE TABLE hltb_dataset (
    hltb_id               INTEGER PRIMARY KEY CHECK (hltb_id > 0),
    match_key             TEXT NOT NULL CHECK (length(match_key) > 0),
    release_year          INTEGER
                          CHECK (release_year IS NULL OR (release_year BETWEEN 1000 AND 9999)),
    kind                  TEXT NOT NULL CHECK (length(kind) > 0),
    main_story_minutes    INTEGER
                          CHECK (main_story_minutes IS NULL
                                 OR (main_story_minutes > 0 AND main_story_minutes <= 100000)),
    main_extras_minutes   INTEGER
                          CHECK (main_extras_minutes IS NULL
                                 OR (main_extras_minutes > 0 AND main_extras_minutes <= 100000)),
    completionist_minutes INTEGER
                          CHECK (completionist_minutes IS NULL
                                 OR (completionist_minutes > 0 AND completionist_minutes <= 100000)),
    CHECK (
        main_story_minutes IS NOT NULL
        OR main_extras_minutes IS NOT NULL
        OR completionist_minutes IS NOT NULL
    ),
    CHECK (
        (main_story_minutes IS NULL OR main_extras_minutes IS NULL
            OR main_story_minutes <= main_extras_minutes)
        AND (main_extras_minutes IS NULL OR completionist_minutes IS NULL
            OR main_extras_minutes <= completionist_minutes)
        AND (main_story_minutes IS NULL OR completionist_minutes IS NULL
            OR main_story_minutes <= completionist_minutes)
    )
);

CREATE INDEX idx_hltb_dataset_key ON hltb_dataset(match_key);

CREATE TABLE hltb_dataset_meta (
    singleton  INTEGER PRIMARY KEY CHECK (singleton = 1),
    version    TEXT    NOT NULL,
    source     TEXT    NOT NULL,
    crawled_at TEXT,
    seeded_at  INTEGER NOT NULL,
    row_count  INTEGER NOT NULL CHECK (row_count >= 0)
);

-- One row per explicit live lookup run. It is not a Refresh scope and never touches refresh_runs.
CREATE TABLE hltb_lookup_runs (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    status        TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'partial', 'failed')),
    started_at    INTEGER NOT NULL,
    finished_at   INTEGER,
    total         INTEGER NOT NULL DEFAULT 0 CHECK (total >= 0),
    done          INTEGER NOT NULL DEFAULT 0 CHECK (done >= 0),
    matched       INTEGER NOT NULL DEFAULT 0 CHECK (matched >= 0),
    unmatched     INTEGER NOT NULL DEFAULT 0 CHECK (unmatched >= 0),
    failed        INTEGER NOT NULL DEFAULT 0 CHECK (failed >= 0),
    error_code    TEXT,
    error_message TEXT
);

CREATE INDEX idx_hltb_lookup_runs_started ON hltb_lookup_runs(started_at DESC);
CREATE INDEX idx_hltb_lookup_runs_active ON hltb_lookup_runs(status)
    WHERE status IN ('queued', 'running');

CREATE TABLE hltb_source_state (
    singleton       INTEGER PRIMARY KEY CHECK (singleton = 1),
    status          TEXT NOT NULL
                    CHECK (status IN ('unknown', 'ok', 'partial', 'rate_limited',
                                      'blocked', 'offline', 'error')),
    last_success_at INTEGER,
    last_attempt_at INTEGER,
    retry_after_at  INTEGER,
    last_error      TEXT
);

INSERT INTO hltb_source_state (singleton, status) VALUES (1, 'unknown');

-- The read surface for Games plus their HLTB Time. v_games stays byte-for-byte the v1 view.
CREATE VIEW v_games_hltb AS
SELECT
    v.*,
    CASE WHEN h.app_id IS NULL THEN 0 ELSE 1 END AS has_hltb,
    h.hltb_id                                   AS hltb_id,
    h.main_story_minutes                        AS hltb_main_story_minutes,
    h.main_extras_minutes                       AS hltb_main_extras_minutes,
    h.completionist_minutes                     AS hltb_completionist_minutes,
    h.confidence                                AS hltb_confidence,
    h.updated_at                                AS hltb_updated_at
FROM v_games v
LEFT JOIN hltb_times h ON h.app_id = v.app_id;
