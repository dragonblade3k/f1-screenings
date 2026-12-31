// Duplicate detection for ingested candidates.
//
// The matching rule is kept separate from the database access on purpose: the
// rule is where the bugs live and it is pure, so it can be tested without a
// database. `isDuplicate` in scripts/ingest.ts does the I/O and calls this.
//
// The time half of the rule compares instants, not the text the instants were
// written in. It used to compare the text, which is the one column the repo
// documents as not comparable: `startTimeIST` keeps whatever the model wrote
// and `startsAt` is the instant, and the prompt asks only for a "best effort
// ISO 8601 string". The same 6:30 pm therefore arrives from two source pages
// as "2026-03-15T18:30:00+05:30" and as "2026-03-15T18:30", and on text those
// are two different events. Both parse to the same instant and both render as
// "Sun, 15 Mar · 6:30 pm", so the review queue showed two cards a reviewer had
// no way to tell apart, and approving both published the same screening twice
// on a page whose whole claim is that it is the one place to look.
//
// The session half compares what the two rows render as, not the text they hold.
// It used to be a SQL `where: { session }` on the exact string in
// `scripts/ingest.ts`, so the comparison never reached this module at all. That
// column is a plain `String`, and `update-and-approve` writes whatever the edit
// form's free text input held, so a reviewer who retyped "Race" over "RACE"
// made that row invisible to the narrowing for every later run. The display
// layer has always been defensive here: `sessionKind` splits on "|", trims and
// uppercases, so "Race", "RACE ", "RACE|SPRINT" and "RACE" are one badge
// reading "Race". The dedupe was the only place that read them as four
// different sessions, which put the same screening in the queue as several
// cards a reviewer could not tell apart, for the same reason and with the same
// consequence as the time half above.
//
// The venue half asks the read path's `venueName` whether a value names a venue
// at all, rather than only checking for the empty string. The guard against
// collapsing unnamed rows into one duplicate was written for the empty string,
// but the extractor has two ways of saying it could not read a venue and the
// other one is a placeholder: `scripts/ingest.ts` rejects only the empty
// string, so the literal "undefined", "null" and "string" are stored verbatim,
// and the public card already renders all of them as "Venue not named". On the
// text comparison those placeholders were a venue, equal to each other, so two
// unrelated screenings whose venue the model failed to read were a duplicate
// pair and the second was discarded before any human saw it.
//
// The time half asks the same question of its own fallback. Comparing instants
// only decides a pair where both sides state a clock reading; everything else
// still comes down to the text, and that text was read raw. A row whose start
// time the extractor could not read holds either "" or a placeholder, the same
// two spellings the venue half had to reconcile, and `formatWhen` has always
// answered the same for both by omitting the time line. So the queue showed one
// screening as two cards reading identically, which is the failure the time
// half was separated out to fix, reached through the one axis the fix did not
// normalize.

import { clean, parseISTClockInstant, sessionKind, venueName as statedVenue } from "./format";
import type { SessionKind } from "./format";

export function normalizeKey(s: string | null | undefined): string {
  return (s ?? "").toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * The comparable form of a venue name, or "" when the value names no venue.
 *
 * This goes through `venueName` rather than straight to `normalizeKey` because
 * the empty string is not the only way an extraction says it could not read a
 * venue. `venueName` is the read path's answer to the same question and it
 * already rejects the placeholders the extractor leaves behind, the literal
 * "undefined", "null" and "string" among them, which are documented as real
 * values in the database and which the public card renders as "Venue not
 * named". Asking it here is what keeps one definition of a named venue on both
 * sides instead of two that disagree.
 */
export function venueKey(raw: string | null | undefined): string {
  return normalizeKey(statedVenue(raw));
}

/**
 * The comparable form of a session value: the kind it renders as.
 *
 * This goes through `sessionKind` for the reason `venueKey` goes through
 * `venueName`. The read path already decided what this column means, and the
 * answer is deliberately insensitive to case, surrounding space and the "|"
 * separated hedge the extractor writes when a venue shows the whole weekend.
 * Asking it here keeps one definition of "the same session" on both sides
 * instead of two that disagree, which is what a raw text comparison was.
 *
 * "unknown" is a kind like any other and compares equal to itself, unlike the
 * empty venue. A row whose session never resolved is still pinned by its venue
 * and its instant, so two such rows are the same screening; and keeping them
 * comparable is what stops this change from losing a match that the exact text
 * comparison used to make.
 */
export function sessionKey(raw: string | null | undefined): SessionKind {
  return sessionKind(raw ?? "");
}

/**
 * The comparable form of a start time's text, for the comparison that happens
 * when at least one side denotes no instant: "" when the value states no time
 * at all, and the normalized text otherwise.
 *
 * This goes through `clean` for the reason `venueKey` goes through `venueName`.
 * A value states no time in two ways, not one: the field is empty, or it holds
 * a placeholder the extractor left behind, the literal "undefined", "null" or
 * "string". `formatWhen` already reads both as stating nothing and both cards
 * render both by omitting the time line, so the two rows a reviewer is looking
 * at say the same thing about when the screening is. Only this comparison
 * disagreed, because it read the stored text: "undefined" was a time, equal to
 * itself and to nothing else, so a row holding it and a row holding "" were two
 * different moments at the same venue in the same session.
 *
 * Prose is not a placeholder and keeps the reading it had. "8 PM Sunday" is an
 * imprecise claim about when the screening is rather than the absence of one,
 * which is the same line `formatWhen` draws when it echoes prose and answers
 * null for a placeholder.
 */
export function startTimeKey(raw: string | null | undefined): string {
  return normalizeKey(clean(raw));
}

export type EventKey = {
  venueName: string;
  session: string;
  startTimeIST: string;
};

/**
 * Two extractions describe the same event when they name the same venue, in the
 * same session, at the same time. The venue is compared on normalized text,
 * because the same venue arrives from different sources as "Doolally Taproom",
 * "doolally taproom" and "Doolally  Taproom". The time is compared as an
 * instant, because the same moment arrives written several different legal
 * ways; see `isSameStartTime`. The session is compared as the kind it renders
 * as; see `sessionKey`.
 *
 * All three axes are checked here rather than left to the caller. The session
 * axis used to be a SQL filter in `scripts/ingest.ts` and that is exactly how
 * it went wrong: a caller narrowing on one axis while this function owns the
 * other two is a rule in two places, and the half outside this file was the
 * half with no tests. A pre-filter in SQL can only ever be correct by being
 * looser than this function, never by replacing part of it.
 *
 * An extraction with no venue name matches nothing. Treating unnamed as equal
 * would collapse every unnamed row into a single duplicate and silently drop
 * real events whose venue the model failed to read. "No venue name" is
 * `venueKey` returning "", which covers the placeholder the extractor writes as
 * well as the empty string.
 */
export function isSameEvent(a: EventKey, b: EventKey): boolean {
  const venue = venueKey(a.venueName);
  if (!venue) return false;
  if (venue !== venueKey(b.venueName)) return false;
  if (sessionKey(a.session) !== sessionKey(b.session)) return false;
  return isSameStartTime(a.startTimeIST, b.startTimeIST);
}

/**
 * Two start times are the same when they denote the same moment, and the text
 * they were written in is only consulted when at least one of them does not
 * denote a moment at all.
 *
 * Both sides have to carry a clock reading for the instants to be compared.
 * That is what stops this widening into a wrong answer: a value that is a date
 * alone means the page never printed a time, and reading it as an instant
 * would make it equal to a stated 05:30 IST. Those fall through to the text
 * comparison, which is exactly what they got before, so this can only ever
 * match more pairs that name the identical wall clock moment and never pairs
 * whose times were stated to different precision.
 *
 * That text comparison goes through `startTimeKey` rather than `normalizeKey`,
 * so the two spellings of "this row states no time" compare equal to each
 * other; see there.
 */
function isSameStartTime(a: string, b: string): boolean {
  const ai = parseISTClockInstant(a);
  const bi = parseISTClockInstant(b);
  if (ai && bi) return ai.getTime() === bi.getTime();
  return startTimeKey(a) === startTimeKey(b);
}
