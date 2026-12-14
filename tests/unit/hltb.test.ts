import { describe, expect, it } from "vitest";
import {
  chooseHltbCandidate,
  hltbMatchKey,
  hoursToMinutes,
  isSteamPlatformList,
  type HltbCandidate,
} from "../../src/shared/hltb.ts";

function candidate(
  overrides: Partial<HltbCandidate> & Pick<HltbCandidate, "hltbId">,
): HltbCandidate {
  return {
    releaseYear: null,
    kind: "game",
    mainStoryMinutes: 600,
    mainExtrasMinutes: 900,
    completionistMinutes: 1200,
    ...overrides,
  };
}

describe("hltbMatchKey", () => {
  it("normalizes punctuation, symbols, articles, and multi-letter Roman numerals", () => {
    expect(hltbMatchKey("The Witcher 3: Wild Hunt")).toBe("witcher 3 wild hunt");
    expect(hltbMatchKey("DARK SOULS™ III")).toBe("dark souls 3");
    expect(hltbMatchKey("FINAL FANTASY VII")).toBe("final fantasy 7");
    expect(hltbMatchKey("A Plague Tale: Innocence")).toBe("plague tale innocence");
    expect(hltbMatchKey("Assassin's Creed")).toBe("assassins creed");
    expect(hltbMatchKey("Half-Life & Portal")).toBe("half life and portal");
  });

  it("does not turn a single Roman-looking word into a number", () => {
    expect(hltbMatchKey("X")).toBe("x");
    expect(hltbMatchKey("I Am Alive")).toBe("i am alive");
    expect(hltbMatchKey("V Rising")).toBe("v rising");
  });
});

describe("chooseHltbCandidate", () => {
  it("accepts a single title by title alone", () => {
    const decision = chooseHltbCandidate([candidate({ hltbId: 1, releaseYear: 2011 })], null);
    expect(decision).toEqual({
      candidate: expect.objectContaining({ hltbId: 1 }),
      confidence: "medium",
      yearDistance: null,
      ambiguous: false,
    });
  });

  it("accepts an exact title and year as high confidence", () => {
    const decision = chooseHltbCandidate([candidate({ hltbId: 1, releaseYear: 2011 })], 2011);
    expect(decision?.confidence).toBe("high");
    expect(decision?.yearDistance).toBe(0);
  });

  it("tolerates a near year", () => {
    const decision = chooseHltbCandidate([candidate({ hltbId: 1, releaseYear: 2012 })], 2011);
    expect(decision?.confidence).toBe("medium");
    expect(decision?.yearDistance).toBe(1);
  });

  it("rejects a title whose only candidate is years away", () => {
    expect(chooseHltbCandidate([candidate({ hltbId: 1, releaseYear: 1993 })], 2016)).toBeNull();
  });

  it("picks the closest year among same-title candidates", () => {
    const decision = chooseHltbCandidate(
      [
        candidate({ hltbId: 2701, releaseYear: 1993 }),
        candidate({ hltbId: 2708, releaseYear: 2016, completionistMinutes: 1800 }),
      ],
      2016,
    );
    expect(decision?.candidate.hltbId).toBe(2708);
    expect(decision?.confidence).toBe("high");
    expect(decision?.ambiguous).toBe(false);
  });

  it("keeps a same-year tie but marks it ambiguous", () => {
    const decision = chooseHltbCandidate(
      [
        candidate({ hltbId: 1, releaseYear: 2016 }),
        candidate({ hltbId: 2, releaseYear: 2016, kind: "dlc/expansion" }),
      ],
      2016,
    );
    expect(decision?.candidate.hltbId).toBe(1);
    expect(decision?.confidence).toBe("medium");
    expect(decision?.ambiguous).toBe(true);
  });

  it("cannot anchor multiple candidates without a Steam year", () => {
    expect(
      chooseHltbCandidate(
        [candidate({ hltbId: 1, releaseYear: 2006 }), candidate({ hltbId: 2, releaseYear: 2017 })],
        null,
      ),
    ).toBeNull();
  });

  it("ignores candidates without any time", () => {
    expect(
      chooseHltbCandidate(
        [
          candidate({
            hltbId: 1,
            releaseYear: 2016,
            mainStoryMinutes: null,
            mainExtrasMinutes: null,
            completionistMinutes: null,
          }),
        ],
        2016,
      ),
    ).toBeNull();
  });

  it("prefers a game over a DLC when the year is tied", () => {
    const decision = chooseHltbCandidate(
      [
        candidate({ hltbId: 9, releaseYear: 2016, kind: "dlc/expansion" }),
        candidate({ hltbId: 10, releaseYear: 2016, kind: "game" }),
      ],
      2016,
    );
    expect(decision?.candidate.hltbId).toBe(10);
  });
});

describe("isSteamPlatformList", () => {
  it("keeps PC, Mac, Linux, and PC VR", () => {
    expect(isSteamPlatformList("PC")).toBe(true);
    expect(isSteamPlatformList("Linux, Mac, PC")).toBe(true);
    expect(isSteamPlatformList("PC VR")).toBe(true);
    expect(isSteamPlatformList("Mac")).toBe(true);
  });

  it("rejects console, mobile, browser, and lookalike tokens", () => {
    expect(isSteamPlatformList("Nintendo Switch")).toBe(false);
    expect(isSteamPlatformList("PlayStation 4, Xbox One")).toBe(false);
    expect(isSteamPlatformList("Mobile")).toBe(false);
    expect(isSteamPlatformList("Browser")).toBe(false);
    expect(isSteamPlatformList("Amstrad CPC")).toBe(false);
    expect(isSteamPlatformList("NEC PC-98")).toBe(false);
    expect(isSteamPlatformList("Windows Phone")).toBe(false);
    expect(isSteamPlatformList("")).toBe(false);
  });
});

describe("hoursToMinutes", () => {
  it("rounds decimal hours to integer minutes", () => {
    expect(hoursToMinutes(8.54)).toBe(512);
    expect(hoursToMinutes(10.88)).toBe(653);
  });

  it("rejects zero, negative, non-finite, and out-of-range values", () => {
    expect(hoursToMinutes(0)).toBeNull();
    expect(hoursToMinutes(-1)).toBeNull();
    expect(hoursToMinutes(Number.NaN)).toBeNull();
    expect(hoursToMinutes(10_000)).toBeNull();
  });
});
