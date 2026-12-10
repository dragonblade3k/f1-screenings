// The price rule, kept here rather than at the three places that need it.
//
// `priceINR` is an `Int` column, and until this existed every writer built its
// own number for it. Ingestion used `Number.isFinite(Number(e.priceINR)) ?
// Number(e.priceINR) : 0`, which lets a float and a negative straight through:
// `Number.isFinite(499.5)` is true, so a price with paise on it reaches a
// column that cannot hold one, and Prisma refuses the row. That refusal lands
// inside the per-URL try block in `scripts/ingest.ts` that wraps the whole
// events loop, so it does not skip the one bad event, it abandons every
// remaining event extracted from that page. Whether the page is ever read again
// depends on where in the loop the bad event sat. If it was the first, nothing
// was written and the next run walks into the page again. If anything was
// written before it, that row marks the page as ingested and the events after
// the refusal are lost for good. It is the same failure shape the confidence
// fix removed.
//
// The admin routes had their own copy, `parseInt(v, 10)` with a NaN fallback,
// duplicated character for character in `update-and-approve` and
// `manual-create`. `parseInt` reads a prefix and stops, so a reviewer typing
// the price the way it is written in India, "1,500", got 1: the public page
// then advertised a fifteen hundred rupee screening at one rupee. "₹1500" did
// not parse at all and became 0, and 0 renders as "Free entry".
//
// Every one of those failures is silent on a public page, which is why the
// rule is one function with its own tests rather than an expression at each
// call site.

// Prisma's `Int` is a 32-bit signed integer whatever SQLite would store, so a
// value past this cannot be written even though it parses.
const MAX_INT32 = 2 ** 31 - 1;

// Formatting, not value: a single currency marker on either side, commas
// grouping the digits, and the "/-" that an amount written in India usually
// carries after it. The match is anchored, so unlike `parseInt` this cannot
// read a number out of the front of a sentence and discard the rest.
//
// The "/-" is formatting too, and leaving it out was the gap worth closing:
// "₹500/-" is how a venue's own page prints the price, so it is what a
// reviewer pastes into the edit form, and the whole string failed the match
// and stored null. That is milder than the "₹1500" case above, which stored 0
// and advertised free entry, but it is the same shape of silence: the public
// page said "Price not listed" for a screening whose price a human had just
// typed in, and nothing told them it had been dropped. Only the marker itself
// is accepted, not everything a page might put after an amount. "1500
// onwards" stays null on purpose: it names a floor rather than the price, so
// there is no single number to publish, and reading it as one would put a
// figure on the page the source never claimed.
const PRICE_TEXT =
  /^(?:₹|rs\.?|inr)?\s*([0-9][0-9,]*(?:\.[0-9]+)?)\s*(?:\/-\s*)?(?:₹|rs\.?|inr)?$/i;

/**
 * The rupee price to store, or null when there is no usable number.
 *
 * null and 0 are different answers and the column now holds both: 0 is "this
 * screening is free", null is "nobody could read a price off the page". They
 * used to collapse into 0, so every unreadable price was published as "Free
 * entry" on a public listing.
 *
 * A value counts when it reads as a single non-negative number the column can
 * hold. A fraction is rounded to the nearest rupee, because the value is real
 * and only its unit is unrepresentable. Everything else is null: a negative
 * price has no correct reading, a boolean is not a price however readily
 * `Number` turns it into 1, and prose is not a price.
 */
export function normalizePriceINR(raw: unknown): number | null {
  if (typeof raw === "number") return fromNumber(raw);
  if (typeof raw !== "string") return null;

  const m = PRICE_TEXT.exec(raw.trim());
  return m ? fromNumber(Number(m[1].replace(/,/g, ""))) : null;
}

function fromNumber(n: number): number | null {
  if (!Number.isFinite(n) || n < 0) return null;
  const rupees = Math.round(n);
  return rupees > MAX_INT32 ? null : rupees;
}
