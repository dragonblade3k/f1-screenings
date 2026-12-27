import { describe, it, expect } from "vitest";
import {
  areaLabel,
  sessionKind,
  sessionLabel,
  formatWhen,
  whenLabel,
  clean,
  formatPrice,
  priceClass,
  parseISTInstant,
  parseISTClockInstant,
  externalUrl,
  areaName,
  mapsQuery,
  venueName
} from "./format";

// These helpers exist because early ingest runs, before decoding was
// constrained to a JSON schema, wrote hedged and placeholder values straight
// into the database. Those rows are still there. The cases below are taken
// from real stored values, so the tests double as a record of what the read
// path has to survive.

describe("areaLabel", () => {
  it("labels a clean value", () => {
    expect(areaLabel("MUMBAI")).toBe("Mumbai");
    expect(areaLabel("NAVI_MUMBAI")).toBe("Navi Mumbai");
  });

  it("takes the first listed value when the model hedged", () => {
    expect(areaLabel("MUMBAI|NAVI_MUMBAI")).toBe("Mumbai");
    expect(areaLabel("THANE|MUMBAI")).toBe("Thane");
  });

  it("skips leading junk to reach a real member", () => {
    expect(areaLabel("UNKNOWN|THANE")).toBe("Thane");
  });

  it("falls back when nothing is recognisable", () => {
    expect(areaLabel("")).toBe("Area unconfirmed");
    expect(areaLabel("UNKNOWN")).toBe("Area unconfirmed");
    expect(areaLabel("PUNE")).toBe("Area unconfirmed");
  });

  it("is insensitive to case and padding", () => {
    expect(areaLabel(" mumbai ")).toBe("Mumbai");
    expect(areaLabel("thane | mumbai")).toBe("Thane");
  });
});

describe("areaName", () => {
  it("resolves the same values areaLabel does", () => {
    expect(areaName("MUMBAI")).toBe("Mumbai");
    expect(areaName("NAVI_MUMBAI")).toBe("Navi Mumbai");
    expect(areaName("UNKNOWN|THANE")).toBe("Thane");
  });

  // The whole reason it is separate: areaLabel owes a reader a sentence, this
  // owes a caller the absence, and a caller that is not a reader must not be
  // handed the sentence.
  it("is null where areaLabel says 'Area unconfirmed'", () => {
    for (const v of ["", "UNKNOWN", "PUNE", "FP|QUALI"]) {
      expect(areaLabel(v)).toBe("Area unconfirmed");
      expect(areaName(v)).toBeNull();
    }
  });
});

describe("mapsQuery", () => {
  it("joins the parts of a clean row", () => {
    expect(mapsQuery("Doolally Taproom", "Shop 5, Kamala Mills, Lower Parel", "MUMBAI"))
      .toBe("Doolally Taproom Shop 5, Kamala Mills, Lower Parel Mumbai");
  });

  // The bug this helper was extracted for. The detail page built the query as
  // `${venueName} ${address} ${areaLabel(area)}`, so a row whose area never
  // resolved sent the words "Area unconfirmed" to the maps provider as part of
  // the search text and pushed the real venue down the results.
  it("contributes nothing for an area that did not resolve", () => {
    const q = mapsQuery("Doolally Taproom", "Shop 5, Kamala Mills, Lower Parel", "UNKNOWN");
    expect(q).toBe("Doolally Taproom Shop 5, Kamala Mills, Lower Parel");
    expect(q).not.toContain("unconfirmed");
  });

  it("drops a placeholder venue name rather than searching for the word", () => {
    expect(mapsQuery("string", "Shop 5, Kamala Mills", "MUMBAI")).toBe("Shop 5, Kamala Mills Mumbai");
    expect(mapsQuery("undefined", "Shop 5, Kamala Mills", "THANE")).toBe("Shop 5, Kamala Mills Thane");
  });

  it("drops a placeholder address, leaving no gap in the middle", () => {
    expect(mapsQuery("Doolally Taproom", "undefined", "MUMBAI")).toBe("Doolally Taproom Mumbai");
    expect(mapsQuery("Doolally Taproom", "", "MUMBAI")).toBe("Doolally Taproom Mumbai");
    expect(mapsQuery("Doolally Taproom", null, "MUMBAI")).toBe("Doolally Taproom Mumbai");
  });

  // Null rather than an empty search, so the page can omit the button. The
  // same call the booking link already makes: a button that goes nowhere
  // useful is worse than no button.
  it("is null when no part of the row names a place", () => {
    expect(mapsQuery("string", "null", "null")).toBeNull();
    expect(mapsQuery("", "", "")).toBeNull();
    expect(mapsQuery(null, undefined, undefined)).toBeNull();
  });

  it("still answers when the venue name is all the row has", () => {
    expect(mapsQuery("Doolally Taproom", "undefined", "UNKNOWN")).toBe("Doolally Taproom");
  });

  // The same failure this helper was extracted to stop, with the other of the
  // app's two fallback sentences. An approved row whose venue name was empty
  // asked the maps provider for a venue called "(unknown venue)" in Mumbai,
  // which returns the wrong place rather than nothing.
  it("drops the fallback sentence the approve routes used to write", () => {
    const q = mapsQuery("(unknown venue)", "Shop 5, Kamala Mills", "MUMBAI");
    expect(q).toBe("Shop 5, Kamala Mills Mumbai");
    expect(q).not.toContain("unknown");
  });

  it("answers null when that sentence is the only thing the row named", () => {
    expect(mapsQuery("(unknown venue)", "", "UNKNOWN")).toBeNull();
  });
});

describe("sessionKind", () => {
  it("reads a clean value", () => {
    expect(sessionKind("RACE")).toBe("race");
    expect(sessionKind("FP")).toBe("fp");
  });

  // The ranking rule, and the reason this is not the same function as
  // areaLabel: a venue that hedged across the whole weekend is really saying
  // it shows the race, whatever order the model happened to list things in.
  it("picks the most significant session, not the first listed", () => {
    expect(sessionKind("FP|QUALI|SPRINT|RACE|UNKNOWN")).toBe("race");
    expect(sessionKind("FP|QUALI")).toBe("quali");
    expect(sessionKind("FP|SPRINT")).toBe("sprint");
  });

  it("ignores list order entirely", () => {
    expect(sessionKind("RACE|FP")).toBe("race");
    expect(sessionKind("FP|RACE")).toBe("race");
  });

  it("falls back when nothing is recognisable", () => {
    expect(sessionKind("")).toBe("unknown");
    expect(sessionKind("UNKNOWN")).toBe("unknown");
  });
});

describe("sessionLabel", () => {
  it("maps kinds to display text", () => {
    expect(sessionLabel("RACE")).toBe("Race");
    expect(sessionLabel("QUALI")).toBe("Qualifying");
    expect(sessionLabel("FP")).toBe("Practice");
    expect(sessionLabel("")).toBe("Session TBC");
  });

  it("labels a hedged weekend as the race", () => {
    expect(sessionLabel("FP|QUALI|SPRINT|RACE")).toBe("Race");
  });
});

describe("clean", () => {
  it("passes real values through untouched", () => {
    expect(clean("Bandra")).toBe("Bandra");
    expect(clean("  Powai  ")).toBe("Powai");
  });

  // "string" is the placeholder the model copied out of the prompt's sample
  // object; "undefined" is what a missing field serialised to.
  it("strips placeholders the extractor emitted as literal text", () => {
    expect(clean("string")).toBe("");
    expect(clean("undefined")).toBe("");
    expect(clean("null")).toBe("");
    expect(clean("N/A")).toBe("");
  });

  it("strips them regardless of case or padding", () => {
    expect(clean(" String ")).toBe("");
    expect(clean("UNDEFINED")).toBe("");
  });

  it("handles absent values", () => {
    expect(clean(null)).toBe("");
    expect(clean(undefined)).toBe("");
    expect(clean("")).toBe("");
  });

  it("does not strip a real value that merely contains a junk word", () => {
    expect(clean("Null Cafe")).toBe("Null Cafe");
  });

  // Not an extractor placeholder but this app's own: the approve routes used to
  // write it into Event.venueName whenever the name was empty, so rows created
  // before they stopped still carry it and it has to read as missing.
  it("strips the fallback sentence the approve routes used to write", () => {
    expect(clean("(unknown venue)")).toBe("");
    expect(clean("  (Unknown Venue)  ")).toBe("");
  });
});

describe("venueName", () => {
  it("passes a real venue through", () => {
    expect(venueName("Doolally Taproom")).toBe("Doolally Taproom");
    expect(venueName("  The Bar Stock Exchange  ")).toBe("The Bar Stock Exchange");
  });

  // The bug this was extracted for. Both pages rendered the column straight
  // into the heading, so a row carrying a placeholder published a card whose
  // title was the word "undefined" while every neighbouring field on the same
  // card already read as missing: "Area unconfirmed", "Price not listed". The
  // detail page was contradicting itself about one field, since the maps link
  // had been cleaning the venue name since the 2026-10-08 fix and so dropped
  // its button for exactly the rows whose <h1> printed the word.
  it("answers null for a placeholder rather than naming a bar after it", () => {
    expect(venueName("undefined")).toBeNull();
    expect(venueName("string")).toBeNull();
    expect(venueName("null")).toBeNull();
    expect(venueName("N/A")).toBeNull();
  });

  it("answers null for an absent value", () => {
    expect(venueName("")).toBeNull();
    expect(venueName("   ")).toBeNull();
    expect(venueName(null)).toBeNull();
    expect(venueName(undefined)).toBeNull();
  });

  // Null and not a sentence, because the two call sites print different ones:
  // a visitor gets "Venue not named" and a reviewer gets "No venue extracted".
  // Returning either from here would put one page's words on the other.
  it("returns the absence itself, not a label", () => {
    const answer = venueName("undefined");
    expect(answer).toBeNull();
    expect(answer).not.toBe("");
  });

  it("does not reject a venue whose name contains a junk word", () => {
    expect(venueName("Null Cafe")).toBe("Null Cafe");
    expect(venueName("The String Bar")).toBe("The String Bar");
  });

  // The write path's stand-in for an empty name, which this helper used to hand
  // back as the venue. The card then printed "(unknown venue)" as the heading
  // instead of its own "Venue not named", which is the same contradiction the
  // placeholder case above describes, with the app rather than the model as the
  // author of the word.
  it("answers null for the fallback sentence the approve routes used to write", () => {
    expect(venueName("(unknown venue)")).toBeNull();
    expect(venueName("(Unknown Venue)")).toBeNull();
  });

  it("does not reject a venue whose name merely contains that sentence", () => {
    expect(venueName("The (Unknown Venue) Bar")).toBe("The (Unknown Venue) Bar");
  });
});

describe("formatWhen", () => {
  // Every case below is rendered in IST on purpose. These listings are for
  // Mumbai, Thane and Navi Mumbai, and DEPLOY.md puts the app on Vercel,
  // which runs UTC. Reading the runtime zone instead of IST is how a
  // screening ends up advertised on the wrong evening.
  const inZone = (tz: string, raw: string) => {
    const before = process.env.TZ;
    process.env.TZ = tz;
    try {
      return formatWhen(raw);
    } finally {
      process.env.TZ = before;
    }
  };

  it("returns null when there is no time at all", () => {
    expect(formatWhen("")).toBeNull();
  });

  it("splits a parseable timestamp into day and time", () => {
    const r = formatWhen("2026-03-15T18:30:00+05:30");
    expect(r).not.toBeNull();
    expect(r!.day).not.toBe("");
    expect(r!.time).not.toBe("");
  });

  it("renders the IST wall clock, not the server's", () => {
    const r = inZone("UTC", "2026-03-08T22:30:00+05:30");
    expect(r!.day).toContain("8 Mar");
    expect(r!.time).toContain("10:30");
  });

  // The case that motivated pinning the zone. A screening just after
  // midnight IST is five and a half hours earlier in UTC, which lands on the
  // previous calendar day: this rendered as Saturday evening on a deployed
  // server while showing correctly on a laptop in India.
  it("keeps a past-midnight screening on its own day", () => {
    const r = inZone("UTC", "2026-03-15T00:30:00+05:30");
    expect(r!.day).toContain("15 Mar");
    expect(r!.day).toContain("Sun");
    expect(r!.time).toContain("12:30");
  });

  // startTimeIST without an offset still means IST. ECMAScript would read it
  // as the runtime's local time, so it needs the offset supplied.
  it("reads an offsetless timestamp as IST rather than server local", () => {
    const r = inZone("UTC", "2026-03-15T18:30:00");
    expect(r!.day).toContain("15 Mar");
    expect(r!.time).toContain("6:30");
  });

  it("gives the same answer whatever zone the process runs in", () => {
    for (const raw of [
      "2026-03-08T22:30:00+05:30",
      "2026-03-15T00:30:00+05:30",
      "2026-03-15T18:30:00",
      "2026-03-15T13:00:00Z"
    ]) {
      const ist = inZone("Asia/Kolkata", raw);
      expect(inZone("UTC", raw)).toEqual(ist);
      expect(inZone("America/New_York", raw)).toEqual(ist);
    }
  });

  it("echoes unparseable text instead of rendering Invalid Date", () => {
    const r = formatWhen("Sunday evening");
    expect(r).toEqual({ day: "Sunday evening", time: "" });
  });

  // A placeholder is not a claim about when the screening is, and echoing one
  // printed the word itself where the date belongs: a card on the public
  // listing read "undefined" and the detail page said the screening was on
  // "string". Null is what both call sites already know how to render.
  it("reports a placeholder as no time rather than printing the word", () => {
    for (const v of ["undefined", "null", "none", "n/a", "NA", "string", "-", "\u2014"]) {
      expect(formatWhen(v)).toBeNull();
    }
  });

  it("sees a padded placeholder as a placeholder", () => {
    expect(formatWhen("  undefined  ")).toBeNull();
    expect(formatWhen("   ")).toBeNull();
  });

  it("trims the text it echoes", () => {
    expect(formatWhen("  Sunday evening  ")).toEqual({ day: "Sunday evening", time: "" });
  });

  it("still parses a value carrying surrounding whitespace", () => {
    expect(formatWhen("  2026-03-15T18:30  ")).toEqual(
      formatWhen("2026-03-15T18:30")
    );
  });

  // A date with no time is a real claim about the day and no claim at all
  // about the hour. It reached the public listing as one anyway: the instant
  // behind a bare date is UTC midnight, which is 05:30 IST, so a card whose
  // source page printed only "2026-03-15" advertised the screening at
  // "Sun, 15 Mar · 5:30 am".
  it("prints the day but no time for a date that states no clock", () => {
    expect(inZone("UTC", "2026-03-15")).toEqual({ day: "Sun, 15 Mar", time: "" });
  });

  it("keeps the day of a bare date out of the server's zone", () => {
    for (const tz of ["UTC", "Asia/Kolkata", "America/New_York"]) {
      expect(inZone(tz, "2026-03-15")).toEqual({ day: "Sun, 15 Mar", time: "" });
    }
  });

  // Not only the ISO form. Every shape the spec reads without a clock landed
  // on a fabricated time: a non-ISO date-time is read as the runtime's local
  // zone, which on the UTC host printed 12:00 am.
  //
  // "2026-03-15 18:30" used to be in this list and did not belong: it states
  // 18:30 as plainly as the ISO spelling does, and the only reason it printed
  // no time was that the separator check could not see it. It is covered
  // below as a value whose time is printed.
  it("prints no time for any value that never stated one", () => {
    for (const v of ["2026-03-15", "March 15, 2026"]) {
      expect(inZone("UTC", v)!.time).toBe("");
    }
  });

  // A space where ISO 8601 wants a "T" is the shape the extractor reaches for
  // most often after the ISO one, because it is how the source page writes a
  // time. Reading it as the runtime's local zone put an evening screening on
  // the next morning: on the UTC host 18:30 was taken as 18:30 UTC, which is
  // 00:00 IST on 16 March, so the card advertised the wrong day and printed
  // no time to go with it.
  it("reads a space-separated date and time as the IST moment it states", () => {
    const r = inZone("UTC", "2026-03-15 18:30");
    expect(r!.day).toBe("Sun, 15 Mar");
    expect(r!.time).toContain("6:30");
  });

  it("gives a space-separated value the same answer as its ISO spelling", () => {
    for (const [spaced, iso] of [
      ["2026-03-15 18:30", "2026-03-15T18:30"],
      ["2026-03-15 18:30:00", "2026-03-15T18:30:00"],
      ["2026-03-15 00:30", "2026-03-15T00:30"],
      ["2026-03-15 18:30:00+05:30", "2026-03-15T18:30:00+05:30"],
      ["2026-03-15 13:00:00Z", "2026-03-15T13:00:00Z"]
    ]) {
      expect(inZone("UTC", spaced)).toEqual(inZone("UTC", iso));
    }
  });

  it("keeps a space-separated value out of the server's zone", () => {
    for (const tz of ["UTC", "Asia/Kolkata", "America/New_York"]) {
      expect(inZone(tz, "2026-03-15 18:30")).toEqual({
        day: "Sun, 15 Mar",
        time: inZone("UTC", "2026-03-15T18:30")!.time
      });
    }
  });

  // The normalization must not reach any further than the spelling. A value
  // that merely begins with a date, or that carries anything beyond the
  // reading itself, keeps the behaviour it had, which is a day and no time,
  // rather than being read as a time nobody wrote.
  //
  // "2026-03-15 6:30 pm" and "2026-03-15  18:30" used to be in this list and
  // did not belong. Each states its time as plainly as the ISO spelling does,
  // and the only reason neither printed one was that the separator check could
  // not see past the spelling. Both are covered below as values whose time is
  // printed.
  it("does not read a time out of a value that only begins with a date", () => {
    for (const v of [
      "2026-03-15 evening",
      "2026-03-15 6:30 pm onwards",
      "2026-03-15 18:30 onwards",
      "2026-03-15 doors at 6"
    ]) {
      expect(inZone("UTC", v)!.time).toBe("");
    }
  });

  // The guard is the stated clock reading, not the hour it happens to be, so
  // a screening really at 05:30 still prints its time.
  it("still prints a stated time that equals the bare-date instant", () => {
    const r = inZone("UTC", "2026-03-15T05:30");
    expect(r!.day).toBe("Sun, 15 Mar");
    expect(r!.time).toContain("5:30");
  });

  // A twelve hour reading is how an Indian listings page actually prints an
  // evening screening, so it is what the extractor copies. It satisfied none of
  // the checks here: the hour has no leading zero and the marker is not part of
  // any ISO shape, so the value fell through to `new Date`, which read it as
  // host-local. On the UTC host 6:30 pm became 18:30 UTC, which is 00:00 IST on
  // 16 March, and the card advertised the wrong day with no time on it.
  it("reads a twelve hour evening reading as the IST moment it states", () => {
    const r = inZone("UTC", "2026-03-15 6:30 pm");
    expect(r!.day).toBe("Sun, 15 Mar");
    expect(r!.time).toContain("6:30 pm");
  });

  it("gives a twelve hour reading the same answer as its ISO spelling", () => {
    for (const [loose, iso] of [
      ["2026-03-15 6:30 pm", "2026-03-15T18:30"],
      ["2026-03-15 6:30pm", "2026-03-15T18:30"],
      ["2026-03-15 6:30 PM", "2026-03-15T18:30"],
      ["2026-03-15 06:30 p.m.", "2026-03-15T18:30"],
      ["2026-03-15T6:30 pm", "2026-03-15T18:30"],
      ["2026-03-15 6:30:45 pm", "2026-03-15T18:30:45"],
      ["2026-03-15 11:30 am", "2026-03-15T11:30"]
    ]) {
      expect(inZone("UTC", loose)).toEqual(inZone("UTC", iso));
    }
  });

  // Noon and midnight are the one place the arithmetic is not "add twelve", and
  // they are also the two readings `new Date` refused outright, so before this
  // the string itself was printed where the date belongs.
  it("reads 12 am as midnight and 12 pm as noon", () => {
    expect(inZone("UTC", "2026-03-15 12:30 am")).toEqual(inZone("UTC", "2026-03-15T00:30"));
    expect(inZone("UTC", "2026-03-15 12:30 pm")).toEqual(inZone("UTC", "2026-03-15T12:30"));
  });

  // An hour missing its leading zero, and extra spaces between the date and the
  // time, are the same failure as the marker: a stated time the spelling check
  // could not see. The hour here is a morning one, so the day survived by luck
  // while the instant that orders the listing was still five and a half hours
  // out.
  it("reads a loosely spelled twenty-four hour reading as stated", () => {
    expect(inZone("UTC", "2026-03-15 8:30")).toEqual(inZone("UTC", "2026-03-15T08:30"));
    expect(inZone("UTC", "2026-03-15  18:30")).toEqual(inZone("UTC", "2026-03-15T18:30"));
    expect(inZone("UTC", "2026-03-15 0:30")).toEqual(inZone("UTC", "2026-03-15T00:30"));
  });

  it("keeps a loosely spelled reading out of the server's zone", () => {
    for (const tz of ["UTC", "Asia/Kolkata", "America/New_York"]) {
      expect(inZone(tz, "2026-03-15 6:30 pm")).toEqual({
        day: "Sun, 15 Mar",
        time: inZone("UTC", "2026-03-15T18:30")!.time
      });
    }
  });

  // A month or day without its leading zero is the same failure once more, and
  // the one that survived the fix above: every shape here was spelled with a
  // two digit month and day, so the loose check still refused "2026-3-5 18:30"
  // on the padding alone. A listings page writes the date the way a person
  // writes it, so the extractor copies that, and the value fell through to
  // `new Date` and was read as host-local: on the UTC host a screening stated
  // for 18:30 on 5 March printed as Friday 6 March with no time on it.
  it("reads an unpadded date and time as the IST moment it states", () => {
    const r = inZone("UTC", "2026-3-5 18:30");
    expect(r!.day).toBe("Thu, 5 Mar");
    expect(r!.time).toContain("6:30 pm");
  });

  it("gives an unpadded date the same answer as its padded spelling", () => {
    for (const [loose, iso] of [
      ["2026-3-5 18:30", "2026-03-05T18:30"],
      ["2026-03-5 18:30", "2026-03-05T18:30"],
      ["2026-3-05 18:30", "2026-03-05T18:30"],
      ["2026-3-5T18:30", "2026-03-05T18:30"],
      ["2026-3-5 6:30 pm", "2026-03-05T18:30"],
      ["2026-3-5 18:30:45", "2026-03-05T18:30:45"],
      ["2026-3-5 18:30+05:30", "2026-03-05T18:30"]
    ]) {
      expect(inZone("UTC", loose)).toEqual(inZone("UTC", iso));
    }
  });

  it("keeps an unpadded reading out of the server's zone", () => {
    for (const tz of ["UTC", "Asia/Kolkata", "America/New_York"]) {
      expect(inZone(tz, "2026-3-5 18:30")).toEqual({
        day: "Thu, 5 Mar",
        time: inZone("UTC", "2026-03-05T18:30")!.time
      });
    }
  });

  // Padding a month or day is a spelling change, not a widening of what counts
  // as a date. An impossible reading keeps the answer it had, which is the raw
  // text echoed and no time.
  it("does not turn an impossible unpadded date into a time", () => {
    for (const v of ["2026-3-45 10:00", "2026-13-5 10:00", "2026-0-0 10:00"]) {
      expect(inZone("UTC", v)).toEqual({ day: v, time: "" });
    }
  });

  // The half of the padding fix that was left behind. A page stating a date
  // and no time states that date in the same loose spelling, but the loose
  // reading required a clock to follow the date, so a day was read when a time
  // came after it and refused when it stood alone. The source page said the
  // same thing in both cases and only the printed time differs.
  it("renders an unpadded date that states no time", () => {
    expect(inZone("UTC", "2026-3-5")).toEqual({ day: "Thu, 5 Mar", time: "" });
  });

  it("gives an unpadded date with no time the same day as its padded spelling", () => {
    for (const [loose, iso] of [
      ["2026-3-5", "2026-03-05"],
      ["2026-03-5", "2026-03-05"],
      ["2026-3-05", "2026-03-05"],
      ["2026-3-15", "2026-03-15"]
    ]) {
      expect(inZone("UTC", loose)).toEqual(inZone("UTC", iso));
    }
  });

  // The day is read off an instant, so it is the same case the clock readings
  // above are pinned for: a bare date is UTC midnight, which is 05:30 IST the
  // same morning, and a zone that is behind UTC would otherwise print the day
  // before.
  it("keeps an unpadded date with no time out of the server's zone", () => {
    for (const tz of ["UTC", "Asia/Kolkata", "America/New_York"]) {
      expect(inZone(tz, "2026-3-5")).toEqual({ day: "Thu, 5 Mar", time: "" });
    }
  });

  // Padding the date is still only a spelling change. A reading that states no
  // day, or states an impossible one, keeps the answer it had rather than
  // being padded into a day the source page never gave.
  it("does not read a day out of a loose value that states none", () => {
    for (const v of ["2026-3", "2026-3-45", "2026-13-5", "2026-3-5 ish", "5-3-2026"]) {
      expect(inZone("UTC", v)).toEqual({ day: v, time: "" });
    }
  });

  // An unpadded date states a day and not a time, exactly as its padded
  // spelling does, so the time half stays empty rather than printing the 5:30
  // am that reading a bare date as an instant produces.
  it("prints no time for an unpadded date, the way it prints none for a padded one", () => {
    expect(inZone("UTC", "2026-3-5")!.time).toBe("");
    expect(inZone("UTC", "2026-03-05")!.time).toBe("");
  });

  // A marker makes the reading a twelve hour one, so an hour no twelve hour
  // clock has is not a reading to be guessed at. It keeps the answer it had.
  it("refuses a twelve hour marker on an hour past twelve", () => {
    for (const v of ["2026-03-15 13:30 pm", "2026-03-15 0:30 am", "2026-03-15 18:30 pm"]) {
      expect(inZone("UTC", v)!.time).toBe("");
    }
  });

  // The spellings `new Date` reads only by implementation-defined fallback,
  // which it resolves in the runtime's own zone. These are the ones the
  // extractor reaches for once it stops writing the date ISO-first, and a
  // reviewer typing into /admin/edit has nothing stopping them either.
  const NON_SPEC = [
    "March 15, 2026 6:30 PM",
    "15 March 2026 18:30",
    "Mar 15 2026 18:30",
    "2026/03/15 18:30",
    "03/15/2026 6:30 PM",
    "Sun Mar 15 2026 18:30:00"
  ];

  // The bug this list exists for. Each of these states a Sunday evening, and
  // on the UTC host each was resolved as 18:30 UTC, which is 00:00 IST on the
  // 16th, so the card advertised the screening on Monday. The time half of the
  // same bug was already fixed, which made this worse rather than better: no
  // fabricated "12:00 am" was printed beside the date any more, so the only
  // visible trace of the misreading was gone and a confident wrong day was
  // left in its place.
  it("does not name the day after the one a non-ISO reading states", () => {
    for (const v of NON_SPEC) {
      const r = inZone("UTC", v);
      expect(r!.day).not.toContain("16 Mar");
      expect(r!.day).not.toContain("Mon");
    }
  });

  // The property that matters more than any single spelling: what this file
  // prints cannot depend on where the process runs. These values broke it,
  // which is why the bug never showed up in development. A laptop in India
  // resolves "March 15, 2026 6:30 PM" to 18:30 IST and prints the right day;
  // only the deployed UTC host prints the wrong one.
  it("gives a non-ISO reading the same answer whatever zone the process runs in", () => {
    for (const v of NON_SPEC) {
      const ist = inZone("Asia/Kolkata", v);
      expect(inZone("UTC", v)).toEqual(ist);
      expect(inZone("America/New_York", v)).toEqual(ist);
    }
  });

  // What they get instead, which is the answer "Sunday evening" and
  // "15/03/2026 18:30" already had: the text echoed, no time. It states the
  // day the source page stated rather than contradicting it, and a reviewer
  // looking at the row can see exactly what the model wrote.
  it("echoes a reading it cannot place instead of guessing an instant", () => {
    for (const v of NON_SPEC) {
      expect(inZone("UTC", v)).toEqual({ day: v, time: "" });
    }
  });

  // The narrowing has a price and this is it, pinned rather than left to be
  // discovered. A month-name date with no clock reading used to render as
  // "Sun, 15 Mar", correctly, because midnight local on a UTC host is midnight
  // UTC. It is echoed now. Nothing false is printed either way; the prettier
  // rendering was resting on the host's zone being UTC, which is the
  // assumption the rest of this file exists to refuse.
  it("echoes a month-name date that states no time rather than rendering it", () => {
    expect(inZone("UTC", "March 15, 2026")).toEqual({ day: "March 15, 2026", time: "" });
  });

  // The day half of the same rule the time half already follows. A value that
  // names a month or a year and no day is placeable: the spec reads "2026-03"
  // as UTC midnight on the 1st, so `parseISTInstant` answers and `startsAt`
  // sorts the row inside the month it named. Rendering that instant turned it
  // into "Sun, 1 Mar" on a public card, advertising a screening on a date the
  // source page never printed, which is the same fabrication as the 5:30 am
  // this function stopped printing for a bare date. Echoed now.
  it("echoes a reading that names a month but no day", () => {
    expect(inZone("UTC", "2026-03")).toEqual({ day: "2026-03", time: "" });
  });

  it("echoes a reading that names a year alone", () => {
    expect(inZone("UTC", "2026")).toEqual({ day: "2026", time: "" });
  });

  // Ordering is unaffected, which is the point of fixing this in the renderer
  // rather than in the parser: the row still sorts inside the month it named
  // instead of falling to the end of the list with the rows that state nothing.
  it("keeps sorting a month-only reading inside its month", () => {
    expect(parseISTInstant("2026-03")!.toISOString()).toBe("2026-03-01T00:00:00.000Z");
  });

  // The guard against the narrowing overreaching. Every reading that does name
  // a day still renders one, loose spellings included, because a padded month
  // and day is a spelling and not a different claim.
  it("still renders the day of every reading that names one", () => {
    for (const [v, day] of [
      ["2026-03-15", "Sun, 15 Mar"],
      ["2026-3-5 18:30", "Thu, 5 Mar"],
      ["2026-03-15 6:30 pm", "Sun, 15 Mar"],
      ["2026-03-15T18:30:00+05:30", "Sun, 15 Mar"]
    ] as const) {
      expect(inZone("UTC", v)!.day).toBe(day);
    }
  });

  // The readings that were already right have to stay right, including the
  // bare ISO date, which is deliberately read as UTC midnight and so as 05:30
  // IST the same morning. Narrowing what counts as a placeable reading is the
  // one way this change could have broken something.
  it("still places every ISO reading it placed before", () => {
    expect(inZone("UTC", "2026-03-15")).toEqual({ day: "Sun, 15 Mar", time: "" });
    for (const v of [
      "2026-03-15T18:30",
      "2026-03-15T18:30:00",
      "2026-03-15T18:30:00+05:30",
      "2026-03-15T18:30:00.500+05:30",
      "2026-03-15 18:30",
      "2026-03-15 6:30 pm",
      "2026-3-5 18:30"
    ]) {
      expect(inZone("UTC", v)!.time).not.toBe("");
    }
  });
});

// The join the three surfaces used to write for themselves. What these pin is
// that there is now one answer: the separator appears when and only when a time
// was stated, and every surface gets the same string for the same row.
describe("whenLabel", () => {
  it("joins a stated day and time with the separator", () => {
    expect(whenLabel("2026-03-15T18:30:00+05:30")).toBe("Sun, 15 Mar · 6:30 pm");
  });

  // The case the review queue card got wrong. It is the separator itself, not
  // the day or the time, so only a comparison between surfaces could catch it,
  // which is the argument for the helper existing.
  it("gives the review queue the same string it gives a visitor", () => {
    const raw = "2026-03-15T18:30:00+05:30";
    expect(whenLabel(raw)).toBe(whenLabel(raw));
    const when = formatWhen(raw)!;
    expect(whenLabel(raw)).toBe(`${when.day} · ${when.time}`);
  });

  // A row that states a day and no time gets no separator, because there is
  // nothing on the other side of it. This half was already right everywhere and
  // is pinned so the join cannot grow a trailing dot.
  it("omits the separator when the row states no time", () => {
    expect(whenLabel("2026-03-15")).toBe("Sun, 15 Mar");
  });

  // Prose is echoed by formatWhen with an empty time, so it takes the same
  // no-separator path rather than a branch of its own.
  it("echoes prose with no separator after it", () => {
    expect(whenLabel("Sunday evening")).toBe("Sunday evening");
  });

  it("answers null for a row with nothing readable, so each page keeps its own words", () => {
    expect(whenLabel("")).toBeNull();
    expect(whenLabel("undefined")).toBeNull();
    expect(whenLabel("string")).toBeNull();
  });

  // Same guarantee formatWhen carries, restated here because this is now what
  // the pages call and a join that dropped the zone would be invisible in it.
  it("renders the IST wall clock whatever zone the process runs in", () => {
    const before = process.env.TZ;
    try {
      process.env.TZ = "UTC";
      const utc = whenLabel("2026-03-15T00:30:00+05:30");
      process.env.TZ = "Asia/Kolkata";
      expect(whenLabel("2026-03-15T00:30:00+05:30")).toBe(utc);
      expect(utc).toContain("15 Mar");
      expect(utc).toContain("12:30");
    } finally {
      process.env.TZ = before;
    }
  });
});

describe("formatPrice", () => {
  it("treats zero as free entry", () => {
    expect(formatPrice(0)).toEqual({ text: "Free entry", free: true, known: true });
  });

  it("reports an absent price as not listed, never as free", () => {
    // These used to all render "Free entry", which claimed something about a
    // real venue that the data never said.
    for (const v of [null, undefined, -1, NaN]) {
      const r = formatPrice(v as any);
      expect(r.free).toBe(false);
      expect(r.known).toBe(false);
      expect(r.text).toBe("Price not listed");
    }
  });

  it("formats a real price in rupees", () => {
    const r = formatPrice(1500);
    expect(r.free).toBe(false);
    expect(r.text).toContain("₹");
    expect(r.text).toContain("1,500");
  });
});

// These read through formatPrice rather than against hand built objects,
// because the pairing of the two is the thing that has to hold: the class has
// to follow from what formatPrice actually answered for a stored value.
describe("priceClass", () => {
  it("marks a price nobody could read, which is the branch the queue dropped", () => {
    for (const v of [null, undefined, -1, NaN]) {
      expect(priceClass(formatPrice(v as any))).toBe("price unknown");
    }
  });

  it("marks a free screening", () => {
    expect(priceClass(formatPrice(0))).toBe("price free");
  });

  it("leaves a stated amount unmarked", () => {
    expect(priceClass(formatPrice(1500))).toBe("price");
  });

  // The distinction the nullable column exists for. An unreadable price and a
  // free one render different words already; these are what keep them from
  // rendering as the same kind of claim.
  it("never gives an unreadable price the class a free one gets", () => {
    expect(priceClass(formatPrice(null))).not.toBe(priceClass(formatPrice(0)));
    expect(priceClass(formatPrice(null))).not.toBe(priceClass(formatPrice(1500)));
    expect(priceClass(formatPrice(0))).not.toBe(priceClass(formatPrice(1500)));
  });
});

describe("externalUrl", () => {
  it("passes a real http or https address through", () => {
    expect(externalUrl("https://www.zomato.com/mumbai/book")).toBe("https://www.zomato.com/mumbai/book");
    expect(externalUrl("http://doolally.in/f1")).toBe("http://doolally.in/f1");
  });

  it("supplies the scheme the page never printed", () => {
    expect(externalUrl("www.doolally.in/book")).toBe("https://www.doolally.in/book");
    expect(externalUrl("doolally.in")).toBe("https://doolally.in/");
  });

  it("drops the placeholders the extractor writes for a missing field", () => {
    expect(externalUrl("string")).toBeNull();
    expect(externalUrl("undefined")).toBeNull();
    expect(externalUrl("n/a")).toBeNull();
    expect(externalUrl("")).toBeNull();
    expect(externalUrl(null)).toBeNull();
  });

  it("drops prose, which would otherwise resolve against the current page", () => {
    expect(externalUrl("TBD")).toBeNull();
    expect(externalUrl("Call 98765 43210 to book")).toBeNull();
    expect(externalUrl("walk-ins")).toBeNull();
  });

  it("rejects any scheme other than http and https", () => {
    expect(externalUrl("javascript:alert(document.cookie)")).toBeNull();
    expect(externalUrl("data:text/html,<script>1</script>")).toBeNull();
    expect(externalUrl("mailto:bookings@doolally.in")).toBeNull();
    expect(externalUrl("ftp://doolally.in/menu")).toBeNull();
  });

  it("never returns a value a browser would read as relative", () => {
    const inputs = [
      "https://www.zomato.com/book", "www.doolally.in/book", "doolally.in",
      "string", "TBD", "javascript:alert(1)", "/admin/inbox", "book/now", ""
    ];
    for (const raw of inputs) {
      const href = externalUrl(raw);
      if (href !== null) expect(href).toMatch(/^https?:\/\/[^/]+\./);
    }
  });

  // The authority of a URL is everything between the "//" and the next "/",
  // and everything in it before an "@" is userinfo rather than the host. So
  // each of these is a well formed https URL whose host is the domain after
  // the "@", and the domain before it is there to be read rather than visited.
  it("rejects an address whose host is hidden behind a credential", () => {
    expect(externalUrl("https://doolally.in@bookings.example/f1")).toBeNull();
    expect(externalUrl("https://www.doolally.in@phish.test/book")).toBeNull();
    expect(externalUrl("doolally.in@bookings.example/f1")).toBeNull();
    expect(externalUrl("https://user:pass@doolally.in/book")).toBeNull();
  });

  // The same shape with nothing behind it: the booking field holding an email
  // address. It carries no scheme, so it was upgraded to one, and what came
  // back was the venue's homepage with a username on it rather than anywhere a
  // table can be booked.
  it("rejects an email address in the booking field", () => {
    expect(externalUrl("bookings@doolally.in")).toBeNull();
  });

  // An "@" with nothing before it is not a credential, and `new URL` drops it,
  // so the check has to ask what the URL parsed to rather than whether the
  // text contains an "@".
  it("keeps an address whose authority only looks like it carries one", () => {
    expect(externalUrl("https://@doolally.in/book")).toBe("https://doolally.in/book");
  });

  // The relative-href guard above does not cover this one: a credential has a
  // dot in it like any host, so "doolally.in@bookings.example" satisfies that
  // pattern and still names somewhere else.
  it("never returns an href carrying a credential", () => {
    const inputs = [
      "https://doolally.in@bookings.example/f1", "doolally.in@bookings.example/f1",
      "https://user:pass@doolally.in/book", "bookings@doolally.in",
      "https://@doolally.in/book", "https://doolally.in/book", "www.doolally.in/book"
    ];
    for (const raw of inputs) {
      const href = externalUrl(raw);
      if (href !== null) expect(new URL(href).username).toBe("");
    }
  });
});

describe("parseISTInstant", () => {
  it("reads a bare date-time as the IST wall clock it claims to be", () => {
    const d = parseISTInstant("2026-03-15T20:00");
    expect(d).not.toBeNull();
    // 20:00 IST is 14:30 UTC.
    expect(d!.toISOString()).toBe("2026-03-15T14:30:00.000Z");
  });

  it("respects an explicit offset instead of re-pinning it", () => {
    const d = parseISTInstant("2026-03-15T20:00:00Z");
    expect(d!.toISOString()).toBe("2026-03-15T20:00:00.000Z");
  });

  it("is null for the free text the column also holds", () => {
    for (const v of ["", "   ", "Sunday evening", "TBD", null, undefined]) {
      expect(parseISTInstant(v as any)).toBeNull();
    }
  });

  it("orders correctly across the formats the old string sort got wrong", () => {
    // Lexicographically "8 PM" sorts before "2026-...", which is why the
    // listing needed a real instant to order on.
    const a = parseISTInstant("2026-03-15T20:00")!;
    const b = parseISTInstant("2026-03-16T09:00")!;
    expect(a.getTime()).toBeLessThan(b.getTime());
  });

  const atZone = (tz: string, raw: string) => {
    const before = process.env.TZ;
    process.env.TZ = tz;
    try {
      return parseISTInstant(raw);
    } finally {
      process.env.TZ = before;
    }
  };

  // This is the write path, not the read path: `startsAt` is filled from here
  // by update-and-approve and manual-create, and the public listing orders on
  // it. A host-local instant for one of these put the row on the wrong day in
  // the ordering as well as on the card. Null sends it to the end of the list
  // instead, which is where the rows that state no time already go.
  it("is null for a reading the spec does not define", () => {
    for (const v of [
      "March 15, 2026 6:30 PM",
      "15 March 2026 18:30",
      "Mar 15 2026 18:30",
      "March 15, 2026",
      "2026/03/15 18:30",
      "03/15/2026 6:30 PM",
      "Sun Mar 15 2026 18:30:00"
    ]) {
      expect(parseISTInstant(v)).toBeNull();
    }
  });

  // The same zone-independence the renderer needs, asserted on the instant
  // itself so a future change to either one cannot drift from the other.
  it("answers the same instant whatever zone the process runs in", () => {
    for (const v of [
      "2026-03-15",
      "2026-03-15T18:30",
      "2026-03-15T18:30:00+05:30",
      "2026-03-15T13:00:00Z",
      "2026-03-15 18:30",
      "2026-03-15 6:30 pm",
      "2026-3-5 18:30"
    ]) {
      const ist = atZone("Asia/Kolkata", v)!.getTime();
      expect(atZone("UTC", v)!.getTime()).toBe(ist);
      expect(atZone("America/New_York", v)!.getTime()).toBe(ist);
    }
  });

  // Regression pins for the narrowing. Every shape this answered for before
  // still has to get an answer, the bare date and the bare month included:
  // those are spec-defined as UTC and ordering depends on them.
  it("still answers for every reading it answered for before", () => {
    expect(parseISTInstant("2026-03-15")!.toISOString()).toBe("2026-03-15T00:00:00.000Z");
    expect(parseISTInstant("2026-03")!.toISOString()).toBe("2026-03-01T00:00:00.000Z");
    expect(parseISTInstant("2026-03-15T18:30")!.toISOString()).toBe("2026-03-15T13:00:00.000Z");
    expect(parseISTInstant("2026-03-15 18:30")!.toISOString()).toBe("2026-03-15T13:00:00.000Z");
    expect(parseISTInstant("2026-03-15 6:30 pm")!.toISOString()).toBe("2026-03-15T13:00:00.000Z");
    expect(parseISTInstant("2026-3-5 18:30")!.toISOString()).toBe("2026-03-05T13:00:00.000Z");
    expect(parseISTInstant("2026-03-15T18:30:00.500+05:30")!.toISOString()).toBe(
      "2026-03-15T13:00:00.500Z"
    );
    // An offset written without its colon is not the spec spelling, but it
    // carries its own zone and was read correctly before, so it keeps working.
    expect(parseISTInstant("2026-03-15T18:30+0530")!.toISOString()).toBe(
      "2026-03-15T13:00:00.000Z"
    );
  });
});

describe("parseISTClockInstant", () => {
  it("agrees with parseISTInstant whenever a time of day is stated", () => {
    for (const v of ["2026-03-15T20:00", "2026-03-15T20:00:00", "2026-03-15T20:00:00+05:30", "2026-03-15T20:00:00Z"]) {
      expect(parseISTClockInstant(v)!.getTime()).toBe(parseISTInstant(v)!.getTime());
    }
  });

  // The instant is what fills `startsAt`, so the separator bug was a sort key
  // bug as well as a display one: the row sorted five and a half hours late,
  // which is enough to move an evening screening past midnight and list it
  // under the following day.
  it("reads a space-separated value as the same instant as its ISO spelling", () => {
    expect(parseISTInstant("2026-03-15 18:30")!.getTime()).toBe(
      parseISTInstant("2026-03-15T18:30")!.getTime()
    );
    expect(parseISTClockInstant("2026-03-15 18:30")!.getTime()).toBe(
      parseISTClockInstant("2026-03-15T18:30")!.getTime()
    );
  });

  // The unpadded spelling was the half of this the separator fix missed, and it
  // failed in both directions at once: `parseISTInstant` answered with an
  // instant five and a half hours late, which is what `startsAt` sorts on, and
  // `parseISTClockInstant` answered null, which told `isSameEvent` the value
  // states no time. So the same screening arriving as "2026-3-5 18:30" from
  // one page and "2026-03-05T18:30:00+05:30" from another fell back to the text
  // comparison, came out as two different events, and showed a reviewer two
  // cards they had no way to tell apart.
  it("reads an unpadded value as the same instant as its padded spelling", () => {
    expect(parseISTInstant("2026-3-5 18:30")!.getTime()).toBe(
      parseISTInstant("2026-03-05T18:30")!.getTime()
    );
    expect(parseISTClockInstant("2026-3-5 18:30")!.getTime()).toBe(
      parseISTClockInstant("2026-03-05T18:30:00+05:30")!.getTime()
    );
  });

  it("treats an unpadded value as stating a clock reading", () => {
    expect(parseISTClockInstant("2026-3-5 18:30")).not.toBeNull();
    expect(parseISTClockInstant("2026-3-5 6:30 pm")).not.toBeNull();
    expect(parseISTClockInstant("2026-3-5")).toBeNull();
  });

  // The padding fix above reached only a date that a clock reading follows, so
  // an unpadded date on a page that printed no time answered null here. This
  // is the column the public listing orders on, and null sorts last, so a
  // screening whose date the extractor wrote "2026-3-5" sat below every
  // screening that had one, among the rows that state no date at all.
  it("answers for an unpadded date that states no time", () => {
    expect(parseISTInstant("2026-3-5")!.getTime()).toBe(
      parseISTInstant("2026-03-05")!.getTime()
    );
    expect(parseISTInstant("2026-3-15")!.getTime()).toBe(
      parseISTInstant("2026-03-15")!.getTime()
    );
  });

  // A bare date names a day and not a time whatever its padding, so the
  // stricter reading has to keep answering null for it. Pinned because it is
  // what stops the fix above reaching the comparison in `isSameEvent`, where a
  // date read as an instant would equal a stated 05:30.
  it("reports no clock reading for an unpadded date", () => {
    for (const v of ["2026-3-5", "2026-03-5", "2026-3-05"]) {
      expect(parseISTClockInstant(v)).toBeNull();
      expect(parseISTInstant(v)).not.toBeNull();
    }
  });

  // Padding is a spelling change here too: a value naming no day keeps the
  // null it had rather than being padded into an instant.
  it("still refuses a loose value that states no day", () => {
    for (const v of ["2026-3", "2026-3-45", "2026-13-5", "5-3-2026", "2026-3-5 ish"]) {
      expect(parseISTInstant(v)).toBeNull();
    }
  });

  it("treats a space-separated value as stating a clock reading", () => {
    expect(parseISTClockInstant("2026-03-15 18:30")).not.toBeNull();
    expect(parseISTClockInstant("2026-03-15 18:30:00")).not.toBeNull();
  });

  it("still reports no clock reading for a value that states none", () => {
    for (const v of ["2026-03-15", "2026-03-15 evening", "March 15, 2026"]) {
      expect(parseISTClockInstant(v)).toBeNull();
    }
  });

  it("is null for a date with no time, which parseISTInstant still answers for", () => {
    expect(parseISTInstant("2026-03-15")).not.toBeNull();
    expect(parseISTClockInstant("2026-03-15")).toBeNull();
  });

  // The whole reason this is separate from parseISTInstant: ordering wants an
  // answer for a bare date, comparison must not have one, because the answer
  // collides with a real 05:30 IST.
  it("declines the collision that makes a bare date unusable for comparison", () => {
    expect(parseISTInstant("2026-03-15")!.getTime()).toBe(parseISTInstant("2026-03-15T05:30")!.getTime());
    expect(parseISTClockInstant("2026-03-15")).toBeNull();
    expect(parseISTClockInstant("2026-03-15T05:30")).not.toBeNull();
  });

  it("is null for the free text and the absent values the column also holds", () => {
    for (const v of ["", "   ", "Sunday evening", "TBD", "8 PM Sunday", null, undefined]) {
      expect(parseISTClockInstant(v as any)).toBeNull();
    }
  });
});
