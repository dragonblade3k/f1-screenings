// Display helpers shared by the public pages and the admin views, so a
// session or area renders identically everywhere instead of each page
// re-implementing its own label mapping.
//
// These are deliberately defensive. The ingestion step asks a local LLM to
// classify area and session into a fixed set, but the model does not always
// pick one: real rows in the database hold values like "MUMBAI|NAVI_MUMBAI"
// and "FP|QUALI|SPRINT|RACE|UNKNOWN" where it hedged across every option it
// considered. The durable fix belongs in ingestion (constrain decoding to a
// single enum value), but the read path should never render "Unknown" just
// because the writer was sloppy, so these collapse a multi value string down
// to one real value.

const AREAS = ["MUMBAI", "THANE", "NAVI_MUMBAI"] as const;

// Ordered most to least significant. A row that hedged across
// "FP|QUALI|SPRINT|RACE" is really telling us the venue shows the whole
// weekend, so the headline session is the one people care about: the race.
const SESSIONS_BY_SIGNIFICANCE = ["RACE", "SPRINT", "QUALI", "FP"] as const;

function parts(raw: string): string[] {
  return raw ? raw.split("|").map((s) => s.trim().toUpperCase()).filter(Boolean) : [];
}

/** First value the model listed that is a known enum member. */
function firstListed(raw: string, allowed: readonly string[]): string | null {
  return parts(raw).find((p) => allowed.includes(p)) ?? null;
}

/** Highest ranked member present, regardless of the order the model listed them. */
function mostSignificant(raw: string, ranked: readonly string[]): string | null {
  const present = new Set(parts(raw));
  return ranked.find((r) => present.has(r)) ?? null;
}

/**
 * The place an area value names, or null when it names none.
 *
 * Separate from `areaLabel` because the two answers are for different
 * audiences. A reader looking at a row whose area never resolved is owed a
 * sentence saying so, which is what `areaLabel` returns. A caller that is
 * going to hand the value to something other than a reader is owed the
 * absence itself, because a sentence written for a reader is not a place.
 */
export function areaName(a: string): string | null {
  switch (firstListed(a, AREAS)) {
    case "MUMBAI": return "Mumbai";
    case "THANE": return "Thane";
    case "NAVI_MUMBAI": return "Navi Mumbai";
    default: return null;
  }
}

export function areaLabel(a: string): string {
  return areaName(a) ?? "Area unconfirmed";
}

export type SessionKind = "race" | "quali" | "sprint" | "fp" | "unknown";

export function sessionKind(s: string): SessionKind {
  switch (mostSignificant(s, SESSIONS_BY_SIGNIFICANCE)) {
    case "RACE": return "race";
    case "QUALI": return "quali";
    case "SPRINT": return "sprint";
    case "FP": return "fp";
    default: return "unknown";
  }
}

export function sessionLabel(s: string): string {
  switch (sessionKind(s)) {
    case "race": return "Race";
    case "quali": return "Qualifying";
    case "sprint": return "Sprint";
    case "fp": return "Practice";
    default: return "Session TBC";
  }
}

// Every screening listed here happens in Mumbai, Thane or Navi Mumbai, so
// every stored time means IST no matter where the process runs. Both the
// parsing and the rendering have to say so explicitly.
const IST = "Asia/Kolkata";
const IST_OFFSET = "+05:30";

// A trailing Z or +/-HH:MM on an ISO 8601 timestamp.
const HAS_OFFSET = /(?:Z|[+-]\d{2}:?\d{2})$/i;
// A date and a wall clock reading, which is the form that has to be pinned.
// A date with no time is left alone: the spec reads it as UTC, and shifting
// it into IST moves it to 05:30 the same morning, which still prints the
// right day.
const HAS_CLOCK = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

// A complete calendar date, which is what has to be stated before a day is
// printed. The ECMAScript format also defines a year alone and a year and
// month alone, and `new Date` places both at the first instant of the period
// they name, so "2026-03" parses and sorts correctly while naming no day at
// all. That instant is the right answer for ordering and is not an answer
// about which day the screening is on.
const HAS_DAY = /^\d{4}-\d{2}-\d{2}/;

// The same date and clock reading with a space where ISO 8601 puts the "T".
// The prompt asks for a "best effort ISO 8601 string" and this is the shape
// the model most often answers with instead, because it is how a time is
// written on the page it is reading.
const SPACE_SEPARATED = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)/;

// A date and a clock reading written the way a listings page prints the time
// rather than the way ISO 8601 requires it: a month or day without its leading
// zero ("2026-3-5"), a twelve hour marker ("6:30 pm"), an hour without its
// leading zero ("8:30"), more than one space between the date and the time, or
// any combination of those. These are the shapes the extractor reaches for
// after the plain space-separated one, for the same reason it reaches for that
// one: it is copying what the page says.
//
// The date is captured in three parts rather than whole because the padding is
// as loose as the rest of the reading. "2026-3-5 18:30" is a stated time, and
// requiring two digits of month and day refused it for the spelling alone,
// which is the same mistake the separator check made before this block existed.
//
// Anchored at both ends, with only an offset allowed to follow the reading, so
// a value that merely begins with a date and a number keeps whatever reading it
// already had instead of having a time read out of its first few characters.
const LOOSE_CLOCK =
  /^(\d{4})-(\d{1,2})-(\d{1,2})[ T] *(\d{1,2}):(\d{2})(:\d{2}(?:\.\d+)?)?\s*(?:([ap])\.?m\.?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i;

// The same loosely padded date standing on its own, with no clock reading
// after it. The padding capture in LOOSE_CLOCK was added because a page writes
// a date the way a person writes it and the extractor copies that, but it can
// only reach a date that a time follows, and a page that printed no time
// states exactly the same date in exactly the same spelling. So "2026-3-5
// 18:30" was read and rendered "Thu, 5 Mar · 6:30 pm" while "2026-3-5" failed
// ISO_FORM on the padding alone: `startsAt` stayed null, which sorts the row
// below every screening whose date was readable, and the card printed the
// string "2026-3-5" where every other card prints a day. That is the same
// mistake once more, left behind in the one branch the fix did not reach.
//
// Anchored at both ends and holding nothing but the date, so this widens
// nothing that was refused for a reason: a value with any other text around it
// keeps the reading it already had. Month before day is not a guess at what
// the writer meant either. ISO 8601 and every spelling this file accepts put
// the month first and no convention writes a year followed by the day, so
// unlike "03/15/2026" there is no second reading here to be wrong about. The
// refusals above are for readings that are genuinely ambiguous or that `new
// Date` would resolve in the host's own zone, and a bare ISO-ordered date is
// neither.
const LOOSE_DATE = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;

// Rewrite a loosely written date and time as the strict ISO spelling of the
// same moment, so it takes the same path as the ISO form rather than a
// different one.
//
// Everything below keys off HAS_CLOCK, and HAS_CLOCK accepts only a "T" and a
// zero-padded date and hour, so a value written "2026-03-15 18:30",
// "2026-03-15 6:30 pm", "2026-03-15 8:30" or "2026-3-5 18:30" was treated as
// stating no time at all. Each then fell through to a bare `new Date`, which
// reads a non-ISO date-time as the runtime's local zone rather than as IST: on
// the UTC host an 18:30 reading became 18:30 UTC, which is 00:00 IST the
// following morning, so the card printed the day after the one the source page
// stated and `startsAt` sorted it there too. The twelve hour spellings `new
// Date` refuses outright were worse again, because the unparsed string itself
// was printed where the date belongs.
//
// The conversion is explicit rather than left to the runtime. `new Date` does
// read some of these, but which ones and in what zone is unspecified fallback
// behaviour, and the three shapes it happens to reject are exactly the ones
// that reach a public page as raw text. Normalizing to the one spelling the
// spec defines means the answer comes from the ISO path in every case.
//
// It stays a normalization and not a parser: it only ever rewrites a reading
// that names an unambiguous wall clock time, so it can spell a stated time the
// way the rest of this file expects but cannot widen what counts as one.
function isoForm(raw: string): string {
  // The full reading is tried first and the separator rewrite is the fallback,
  // not the other way round. A twelve hour reading can carry a padded hour,
  // "2026-03-15 12:30 am", and the separator rewrite accepts that hour on its
  // own: it would produce "2026-03-15T12:30 am", which satisfies HAS_CLOCK,
  // reaches `new Date` with the marker still attached and parses as nothing at
  // all. Half past midnight would have been published as the literal string.
  const m = LOOSE_CLOCK.exec(raw);
  if (m) {
    const [, year, month, day, hour, minute, seconds, marker, offset] = m;
    const h = hour24(Number(hour), marker);
    if (h !== null) {
      // The month and day are padded, not range checked. An impossible reading
      // is left for `new Date` to refuse, the same way an impossible minute is:
      // "2026-3-45 10:00" becomes "2026-03-45T10:00" and parses as nothing,
      // which is the answer it already had.
      return `${year}-${pad2(month)}-${pad2(day)}T${pad2(h)}:${minute}${seconds ?? ""}${offset ?? ""}`;
    }
  }
  // A date with no clock reading after it, whose padding is loose for the same
  // reason. Tried after the full reading and unable to disagree with it: that
  // one requires a clock and this one refuses anything at all after the date.
  const d = LOOSE_DATE.exec(raw);
  if (d) {
    const [, year, month, day] = d;
    // Padded, not range checked, exactly as above. "2026-3-45" becomes
    // "2026-03-45" and parses as nothing, which is the answer it already had.
    return `${year}-${pad2(month)}-${pad2(day)}`;
  }
  return raw.replace(SPACE_SEPARATED, "$1T$2");
}

/**
 * The twenty-four hour hour a reading names, or null when it names none.
 *
 * A marker makes the reading a twelve hour one, so the hour has to be a legal
 * twelve hour hour: "13:30 pm" is not a time anybody meant and gets no reading
 * rather than a guess at one. 12 am is hour 0 and 12 pm is hour 12, which is
 * the one place the arithmetic is not simply "add twelve".
 *
 * With no marker the reading is already twenty-four hour and only needs its
 * leading zero. Minutes and seconds are passed through untouched, the same way
 * the space-separated rewrite passes them through, and an impossible one is
 * left for `new Date` to refuse.
 */
/** Two digit spelling of a month, day or hour the reading wrote with one. */
function pad2(n: number | string): string {
  return String(n).padStart(2, "0");
}

function hour24(hour: number, marker: string | undefined): number | null {
  if (!marker) return hour >= 0 && hour <= 23 ? hour : null;
  if (hour < 1 || hour > 12) return null;
  return marker.toLowerCase() === "p" ? (hour % 12) + 12 : hour % 12;
}

// The shapes the ECMAScript Date Time String Format actually defines, once
// `isoForm` has had its go at spelling a loose reading as one of them: a date,
// optionally a clock reading, optionally an offset.
//
// This is the line between a reading `new Date` resolves to a defined answer
// and one it resolves by implementation-defined fallback. The distinction
// matters because that fallback is resolved in the runtime's own zone, and this
// column is IST. "March 15, 2026 6:30 PM" is read as 18:30 wherever the process
// happens to be, which on the Vercel host of DEPLOY.md is 18:30 UTC, and that
// is 00:00 IST on the 16th: a Sunday evening screening published as Monday.
// Every other spelling the extractor reaches for after the ISO one behaves the
// same way, "15 March 2026 18:30", "2026/03/15 18:30", "03/15/2026 6:30 PM"
// and the shape `Date.prototype.toString` itself emits among them.
//
// This is the half of that bug the earlier fix here left behind. Requiring a
// clock reading before a time is printed stopped those values rendering a
// fabricated 12:00 am, which is what made them look wrong; the day went on
// being computed from the host-local instant, so the card kept the wrong date
// and lost the evidence that anything was off.
//
// A value outside this shape therefore states no instant this file can place.
// That is a narrowing and not a parser: such a reading gets the answer
// "Sunday evening" and "15/03/2026 18:30" already get, which is the raw text
// echoed and no time, naming the day the source page stated instead of
// contradicting it. A month-name date carrying no clock reading gives up a
// prettier rendering to this and keeps the day it states.
const ISO_FORM =
  /^\d{4}(?:-\d{2}(?:-\d{2})?)?(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/i;

// ECMAScript reads a date-time carrying no offset as the runtime's local
// time, which on a UTC host is five and a half hours off from what the
// column name promises. Read it as the IST wall clock it is.
function toInstant(raw: string): Date {
  const s = isoForm(raw.trim());
  // A reading the spec does not define is not handed to `new Date` to resolve
  // in whatever zone the host happens to run in. See ISO_FORM.
  if (!ISO_FORM.test(s)) return new Date(NaN);
  return new Date(HAS_CLOCK.test(s) && !HAS_OFFSET.test(s) ? s + IST_OFFSET : s);
}

// startTimeIST is stored as a loose string (ISO preferred, but ingestion
// cannot guarantee it). Format when it parses, fall back to the raw text
// when it does not, rather than showing an "Invalid Date".
/**
 * The instant a loose startTimeIST string denotes, or null when it does not
 * parse. This is what fills the sortable `startsAt` column: the text column
 * keeps whatever the model wrote, and ordering uses this.
 *
 * "Does not parse" means the value is not a reading this file can place in
 * IST, which is stricter than what `new Date` will accept; see ISO_FORM. A row
 * whose start time is written some other way sorts with the rows that state no
 * time rather than onto a day nobody wrote down.
 */
export function parseISTInstant(raw: string | null | undefined): Date | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  const d = toInstant(s);
  return isNaN(d.getTime()) ? null : d;
}

/**
 * The instant a startTimeIST string denotes, but only when the string states a
 * time of day. Null otherwise, including for a value that is a date alone.
 *
 * This exists for comparison rather than for ordering or display, which is why
 * it is stricter than `parseISTInstant`. That one answers for every value it
 * can read, a bare date included, which it takes as UTC midnight and so as
 * 05:30 IST the same morning. That is the right answer for sorting, where a
 * day with no time still has to land on its own day. It is the wrong answer
 * for asking whether two extractions name the same moment: "2026-03-15" and
 * "2026-03-15T05:30" come out as the identical instant while meaning different
 * things, one a time nobody could read off the page and the other a time
 * somebody wrote down. Requiring a clock reading on both sides keeps those
 * apart, and leaves a comparison involving a bare date to fall back to the
 * text, which is all it ever had to go on.
 */
export function parseISTClockInstant(raw: string | null | undefined): Date | null {
  const s = isoForm((raw ?? "").trim());
  return HAS_CLOCK.test(s) ? parseISTInstant(s) : null;
}

// Ingestion writes whatever the extractor produced, and some rows carry the
// literal strings "undefined", "null", or the placeholder "string" where a
// field was missing. Render nothing rather than printing the word.
//
// "(unknown venue)" is on the list for a different reason: no model ever wrote
// it, this app did. `Event.venueName` is a required column, so all three
// approve paths substituted that sentence when the venue name was empty, and
// nothing on the read path knew it was a stand-in. The card printed it as the
// name of the bar, beside an "Area unconfirmed" that reads as missing, and
// `mapsQuery` sent it to the maps provider as the venue to search for. The
// write paths no longer invent it; it stays here because rows written before
// that still hold it, which is what invariant 4 asks of this file.
const JUNK = new Set([
  "undefined",
  "null",
  "none",
  "n/a",
  "na",
  "string",
  "-",
  "—",
  "(unknown venue)"
]);

export function clean(raw: string | null | undefined): string {
  const v = (raw ?? "").trim();
  return JUNK.has(v.toLowerCase()) ? "" : v;
}

/**
 * The venue a row names, or null when it names none.
 *
 * Same split as `areaName` and `areaLabel`, and it exists for the same reason:
 * the two callers want different sentences. The public pages owe a visitor
 * something that reads as a listing with a missing name, the review queue owes
 * a reviewer something that says the extraction failed, and neither sentence is
 * the venue, so the helper answers with the absence and each page supplies its
 * own words.
 *
 * `venueName` is the one free text field on the card that was never cleaned.
 * Its EVENT_SCHEMA entry is a plain `type: "string"`, so unlike area and
 * session there is no enum for constrained decoding to enforce and the prompt's
 * instruction not to echo a placeholder is the only thing standing between the
 * model and the literal "undefined" or "string" in the heading. Invariant 1's
 * lesson is that such an instruction guarantees nothing. `scripts/ingest.ts`
 * rejects only the empty string, so the word is stored verbatim and the card
 * printed it as the name of the bar.
 */
export function venueName(raw: string | null | undefined): string | null {
  return clean(raw) || null;
}

/**
 * Whether a value states a calendar day, rather than merely being placeable on
 * one.
 *
 * This is the question `parseISTClockInstant` asks about a time of day, asked
 * about the day itself and for the same reason: `formatWhen` prints both, and
 * each should be printed only when the row stated it. A loosely spelled date
 * counts, because "2026-3-5 18:30" does state a day and only its padding is
 * loose, which is why this reads the normalized form rather than the raw one.
 */
function statesDay(raw: string): boolean {
  return HAS_DAY.test(isoForm(raw.trim()));
}

/**
 * The day and time to print for a startTimeIST value, or null when the row
 * states no time and the page should say so itself.
 *
 * The raw value goes through `clean` first, which is what separates the two
 * kinds of unparseable string. Prose a human wrote, "Sunday evening", is a
 * real if imprecise claim about when the screening is, so it is echoed. A
 * placeholder the extractor left behind, "undefined" or the literal "string",
 * claims nothing, and echoing it printed the word itself as the date on the
 * public listing. Null is the right answer for those because both call sites
 * already handle it: the card omits the date line and the detail page prints
 * "To be confirmed".
 *
 * Each half of the answer is printed only when the row stated that half. A
 * value carrying no clock reading gets no time, and a value naming no day gets
 * no rendered day either, both for the same reason: an instant this file had to
 * invent in order to sort the row is not a claim about when the screening is.
 */
export function formatWhen(raw: string): { day: string; time: string } | null {
  const v = clean(raw);
  if (!v) return null;
  const d = parseISTInstant(v);
  // A value that places on a day without naming one is echoed, exactly as
  // prose with no instant is. "2026-03" states a month, `parseISTInstant`
  // answers with the first instant of it because ordering needs an answer, and
  // rendering that instant printed "Sun, 1 Mar": a screening advertised on a
  // date the source page never gave. This is the day half of the mistake the
  // time half of this function already refuses; see statesDay.
  if (!d || !statesDay(v)) return { day: v, time: "" };
  return {
    day: d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: IST }),
    // Only a value that stated a clock reading gets a time printed. The day
    // comes from `parseISTInstant`, which answers for a bare date by reading it
    // as UTC midnight, and that is the right answer for the day: 05:30 IST the
    // same morning still lands on the morning the page named. It is not an
    // answer about the time, and printing it rendered a row whose source said
    // only "2026-03-15" as "Sun, 15 Mar · 5:30 am", a start time nobody
    // wrote down and one no bar in Mumbai is showing a race at. The same held
    // for every other shape with no clock the spec recognises: a value the
    // runtime reads as host-local, "2026-03-15 18:30", printed 12:00 am. An
    // omitted time is the honest reading, and both call sites already drop the
    // time when it is empty, because prose with no instant takes this path too.
    time: parseISTClockInstant(v)
      ? d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: IST })
      : ""
  };
}

/**
 * The one line to print for a startTimeIST value, or null when the row states
 * no time and the page should supply its own words for that.
 *
 * `formatWhen` answers in two parts because the time half is printed only when
 * the row stated one, and every surface then has to join those parts back into
 * a sentence. All three wrote that join for themselves, as near copies of the
 * same conditional, and the copies disagreed: both public surfaces separate the
 * day from the time with a middle dot and the review queue card separated them
 * with a space, so the same row read "Sun, 15 Mar · 6:30 pm" to a visitor and
 * "Sun, 15 Mar 6:30 pm" to the reviewer deciding whether to publish it.
 *
 * This is the same failure `priceClass` was pulled out for, one field over, and
 * it is what invariant 4 asks this file to hold: a page that re-implements a
 * label locally is a label with no single definition, and the copy that drifts
 * is found by reading all three rather than by reading one.
 *
 * Null is returned rather than a sentence because the three surfaces genuinely
 * want different words for a row with no readable time: the cards omit the line
 * and the detail page prints "To be confirmed". That is the same split
 * `areaName` and `venueName` make, and for the same reason.
 */
export function whenLabel(raw: string): string | null {
  const when = formatWhen(raw);
  if (!when) return null;
  return when.time ? `${when.day} · ${when.time}` : when.day;
}

// Three outcomes, not two. A null price means nobody could read one off the
// source page, and saying "Free entry" about it is a claim the data does not
// support. `known` lets a caller style an unknown price differently from a
// genuinely free one. Still defensive per invariant 4: a negative cannot come
// from `normalizePriceINR` any more, but it is treated as unknown rather than
// free if one ever appears.
export function formatPrice(
  p: number | null | undefined
): { text: string; free: boolean; known: boolean } {
  if (p === null || p === undefined || !Number.isFinite(p) || p < 0) {
    return { text: "Price not listed", free: false, known: false };
  }
  if (p === 0) return { text: "Free entry", free: true, known: true };
  return { text: `₹${p.toLocaleString("en-IN")}`, free: false, known: true };
}

/**
 * The class list to render a price with, so the three outcomes `formatPrice`
 * distinguishes stay visually distinct on every surface that shows a price.
 *
 * This is here because it was not: each page built the className for itself,
 * as a near copy of the same expression, and the copies disagreed. The public
 * card marked an unreadable price as well as a free one. The review queue card
 * marked only the free one, so a row whose price nobody could read carried the
 * same weight as a confirmed amount, and the reviewer reading that card is the
 * one person deciding whether to publish the row. `known` is returned for this
 * and nothing else, which is why the branch that drops it is a bug rather than
 * a style choice, and invariant 4 puts the decision here for exactly this
 * failure: a helper cannot disagree with itself.
 *
 * Unknown is checked before free because an unknown price is not free and the
 * two states are never both worth marking: a price that was never read has no
 * amount to be zero.
 */
export function priceClass(p: { free: boolean; known: boolean }): string {
  if (!p.known) return "price unknown";
  return p.free ? "price free" : "price";
}

/**
 * The search text for a maps link to a venue, or null when the row names
 * nowhere to look and the page should omit the link rather than open a map of
 * nothing in particular.
 *
 * Every part of this string is a claim about where the venue is, so every part
 * has to be one the row actually made. `areaLabel` is the right source for the
 * page body and the wrong one here: its fallback, "Area unconfirmed", is a
 * sentence written for a reader, and sending it as search text asks the maps
 * provider to find a venue in a place that does not exist, which pushes the
 * real venue down the results it does return. `areaName` answers null instead,
 * so an unresolved area contributes nothing at all.
 *
 * The venue name goes through `venueName` and the address through `clean` for
 * the same reason. The address already did at the one call site, but the venue
 * name did not, so a row holding the literal "string" where the venue belongs
 * searched for that word. Dropping empty parts rather than joining them also
 * keeps a missing address from leaving a gap in the middle of the query.
 */
export function mapsQuery(
  venue: string | null | undefined,
  address: string | null | undefined,
  area: string | null | undefined
): string | null {
  const stated = [venueName(venue) ?? "", clean(address), areaName(area ?? "") ?? ""];
  const q = stated.filter(Boolean).join(" ");
  return q || null;
}

// Links are the one extracted field with no protection at all. `bookingUrl` is
// whatever the model read off the page and its EVENT_SCHEMA entry is a plain
// `type: "string"`, so constraining decoding buys nothing here the way an enum
// does for area and session. A value only has to be non-empty for a page to
// render a link, and four kinds of non-address arrive often enough to matter:
// the placeholders the JUNK set above already knows about, prose like "TBD",
// a real address written without its scheme, "www.doolally.in/book", and an
// address whose authority carries a credential,
// "https://doolally.in@bookings.example/f1". The scheme-less one is not an
// absolute URL, so a browser resolves it against the page it is on and a
// booking button lands on /events/<id>/www.doolally.in/book. A `javascript:`
// value would be absolute and would run in this site's origin.
//
// The credential is the one of the four that reads as an address and is not
// one. Everything before the "@" in an authority is userinfo, so the host is
// what follows it: that value is a valid https URL pointing at
// bookings.example, and the venue's own domain is in it to be read by a person
// glancing at the link rather than to be visited. `new URL` resolves it that
// way correctly and `LINKABLE_HOST` agreed, because it only ever saw
// `u.hostname`, so the value passed every check here and the card rendered a
// booking button whose href opens with the right domain and whose destination
// is a different site. The same shape also arrives with no malice behind it:
// an email address in the booking field, "bookings@doolally.in", carries no
// scheme, so it was upgraded to "https://bookings@doolally.in/", the venue's
// homepage with "bookings" as a username on it.
//
// A host has at least one dot, which is what separates an address from a word.
const LINKABLE_HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

function asHttpUrl(candidate: string): string | null {
  let u: URL;
  try {
    u = new URL(candidate);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  // Rejected rather than stripped, because neither value a strip produces is
  // the address the field claims to hold. Dropping the credential off
  // "https://doolally.in@bookings.example/f1" leaves a link to a host the row
  // never named, and dropping it off "bookings@doolally.in" invents the
  // venue's homepage where the page printed an email. An empty userinfo,
  // "https://@doolally.in/book", is not a credential and `new URL` has already
  // dropped it by here.
  if (u.username || u.password) return null;
  return LINKABLE_HOST.test(u.hostname) ? u.href : null;
}

/**
 * The href to render for an extracted link, or null when there is nothing worth
 * linking to, in which case the page should omit the link entirely rather than
 * render a button that goes nowhere.
 *
 * Only http and https survive. A value carrying any other scheme is rejected
 * outright instead of being rewritten, because a `javascript:` or `data:` href
 * is the model handing the page something to execute, not an address.
 *
 * A scheme-less host is upgraded to https. That is the one guess made here, and
 * it is made because the intent is unambiguous: "www.doolally.in/book" is an
 * address whose scheme the page never printed. Prose is not, so anything with
 * whitespace, and anything whose host is a bare word with no dot, is dropped.
 *
 * A value whose authority carries a credential is dropped too, and it is the
 * one rejection here that is not about what the value fails to be.
 * "https://doolally.in@bookings.example/f1" is a well formed https URL; its
 * host is simply not the host it reads as.
 */
export function externalUrl(raw: string | null | undefined): string | null {
  const v = clean(raw);
  if (!v || /\s/.test(v)) return null;
  return HAS_SCHEME.test(v) ? asHttpUrl(v) : asHttpUrl("https://" + v);
}
