import "dotenv/config";
import * as cheerio from "cheerio";
import { prisma } from "@/lib/prisma.js";
import { isSameEvent, venueKey } from "@/lib/dedupe.js";
import { normalizeConfidence } from "@/lib/confidence.js";
import { normalizePriceINR } from "@/lib/price.js";
import { parseISTInstant } from "@/lib/format.js";
import { EVENT_SCHEMA, extractionPrompt } from "@/lib/extraction.js";

const OLLAMA_URL = process.env.OLLAMA_URL || "http://localhost:11434";
const LLM_MODEL = process.env.LLM_MODEL || "llama3";

const SERPAPI_API_KEY = process.env.SERPAPI_API_KEY || "";

const SERP_ENGINE = process.env.SERP_ENGINE || "google";
const SERP_LOCATION = process.env.SERP_LOCATION || "Mumbai,Maharashtra,India";
const SERP_GL = process.env.SERP_GL || "in";
const SERP_HL = process.env.SERP_HL || "en";

if (!SERPAPI_API_KEY) {
  console.error("Missing SERPAPI_API_KEY in .env");
  process.exit(1);
}

const QUERIES = [
  // broad
  "F1 screening Mumbai",
  "F1 screening Thane",
  "F1 screening Navi Mumbai",
  "Formula 1 screening Mumbai",
  "Formula 1 screening Thane",
  "F1 race screening Mumbai pub",

  // localities (Mumbai)
  "F1 screening Bandra",
  "F1 screening Andheri",
  "F1 screening Lower Parel",
  "F1 screening Powai",

  // localities (Thane)
  "F1 screening Thane West",
  "F1 screening Hiranandani Estate Thane",
  "F1 screening Viviana Mall Thane",
  "F1 screening Ghodbunder Road",

  // localities (Navi Mumbai)
  "F1 screening Vashi",
  "F1 screening Nerul",
  "F1 screening Belapur",
  "F1 screening Kharghar",
  "F1 screening Seawoods"
];

async function serpSearch(q: string, num = 10) {
  const url = new URL("https://serpapi.com/search.json");
  url.searchParams.set("engine", SERP_ENGINE);
  url.searchParams.set("q", q);
  url.searchParams.set("api_key", SERPAPI_API_KEY);

  // These improve locality relevance
  url.searchParams.set("location", SERP_LOCATION);
  url.searchParams.set("gl", SERP_GL);
  url.searchParams.set("hl", SERP_HL);

  // Google typically supports num=10
  url.searchParams.set("num", String(num));

  const res = await fetch(url.toString());
  if (!res.ok) {
    const t = await res.text();
    throw new Error(`SerpAPI error ${res.status}: ${t}`);
  }
  return res.json() as Promise<any>;
}

async function fetchPageText(url: string) {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) throw new Error(`Fetch failed ${res.status}: ${url}`);
  const html = await res.text();

  const $ = cheerio.load(html);
  $("script, style, noscript, svg").remove();

  const title = $("title").text().trim();
  const text = $("body").text().replace(/\s+/g, " ").trim();

  // Keep it bounded for local models
  const trimmed = text.slice(0, 14000);
  return { title, text: trimmed };
}

async function callOllama(prompt: string) {
  const res = await fetch(`${OLLAMA_URL}/api/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: LLM_MODEL,
      prompt,
      stream: false,
      format: EVENT_SCHEMA
    })
  });

  if (!res.ok) {
    const t = await res.text();
    throw new Error(`Ollama error ${res.status}: ${t}`);
  }

  const data = (await res.json()) as any;
  // ollama returns { response: "..." }
  return String(data.response || "").trim();
}

// Has this page already been ingested? Every candidate row records the URL it
// came from, so a single matching row means the page was processed on an
// earlier run and there is nothing new to read from it.
//
// This check is per page, and is made before the page is fetched. It used to
// live at the top of isDuplicate(), which runs once per extracted event: the
// first event from a page wrote its row, and every later event from that same
// page then matched that row's sourceUrl and was discarded as a duplicate of
// itself. Most search hits are listings that name several venues, so in
// practice a page contributed its first venue and the rest were dropped
// silently. Running the check once per page also skips the page fetch and the
// extraction call for pages already seen, instead of paying for both and
// throwing the result away.
async function alreadyIngested(sourceUrl: string) {
  const seen = await prisma.candidate.findFirst({
    where: { sourceUrl },
    select: { id: true }
  });
  return seen !== null;
}

// Dedupe on venue + session + time, against every stored candidate.
//
// The previous version fetched only the single most recent PENDING candidate
// and compared against that, so a duplicate arriving after any other row had
// been written was missed.
//
// Candidates of every status are checked, not just PENDING: a candidate a
// human already rejected should not reappear in the queue on the next run.
//
// The whole comparison runs in JS, and none of the three axes is narrowed in
// SQL. This used to carry `where: { session }`, which looked free and was not:
// the column is a plain `String` holding whatever the extractor or the edit
// form's free text input wrote, so exact text equality excluded rows that the
// rule would have called duplicates and that the public card renders
// identically. A SQL pre-filter is only safe when it is strictly looser than
// `isSameEvent`, and none of these axes has a loose form that SQL can express:
// venue compares on collapsed whitespace, time compares as an instant, and
// session compares as the kind it renders as.
//
// At this scale (tens of candidates) the unnarrowed scan is as trivial as the
// narrowed one was. If it grows, the fix is to store the normalized key on the
// row and put an index on it, not to put a text comparison back in the query.
async function isDuplicate(venueName: string, session: string, startTimeIST: string) {
  const incoming = { venueName, session, startTimeIST };
  // Same question isSameEvent asks, asked once here instead of per stored row.
  if (!venueKey(venueName)) return false;

  const stored = await prisma.candidate.findMany({
    select: { venueName: true, session: true, startTimeIST: true }
  });

  return stored.some((s) => isSameEvent(incoming, s));
}

async function main() {
  console.log("Starting ingestion...");
  const urls: { url: string; name: string; snippet: string }[] = [];

  for (const q of QUERIES) {
    console.log(`Searching: ${q}`);
    const r = await serpSearch(q, 10);

    // SerpAPI: organic_results are the normal Google links
    const items = r?.organic_results || [];
    for (const it of items) {
      if (it?.link) {
        urls.push({
          url: it.link,
          name: it.title || "",
          snippet: it.snippet || ""
        });
      }
    }
  }

  // De-dupe URL list
  const seen = new Set<string>();
  const uniqueUrls = urls.filter((u) => {
    if (seen.has(u.url)) return false;
    seen.add(u.url);
    return true;
  });

  console.log(`Unique URLs to process: ${uniqueUrls.length}`);

  for (const item of uniqueUrls) {
    try {
      if (await alreadyIngested(item.url)) {
        console.log(`Skip (already ingested): ${item.url}`);
        continue;
      }

      console.log(`Fetching: ${item.url}`);
      const { title, text } = await fetchPageText(item.url);

      const prompt = extractionPrompt(item.url, title || item.name, text);
      const out = await callOllama(prompt);

      let parsed: any = null;
      try {
        parsed = JSON.parse(out);
      } catch {
        // If local model outputs imperfect JSON, store candidate for manual review as raw
        await prisma.candidate.create({
          data: {
            status: "PENDING",
            confidence: 0.1,
            venueName: "",
            sourceUrl: item.url,
            sourceTitle: title || item.name,
            sourceSnippet: item.snippet || "",
            rawText: text,
            extractedJson: out
          }
        });
        continue;
      }

      const events: any[] = Array.isArray(parsed?.events) ? parsed.events : [];
      if (events.length === 0) continue;

      for (const e of events) {
        const venueName = String(e.venueName || "");
        const session = String(e.session || "UNKNOWN");
        const startTimeIST = String(e.startTimeIST || "");

        if (!venueName) continue;

        const dup = await isDuplicate(venueName, session, startTimeIST);
        if (dup) continue;

        await prisma.candidate.create({
          data: {
            status: "PENDING",
            confidence: normalizeConfidence(e.confidence),
            sport: "F1",
            area: String(e.area || "UNKNOWN") as any,
            locality: String(e.locality || ""),
            venueName,
            address: String(e.address || ""),
            session: session as any,
            startTimeIST,
            startsAt: parseISTInstant(startTimeIST),
            priceINR: normalizePriceINR(e.priceINR),
            bookingUrl: String(e.bookingUrl || ""),
            contact: String(e.contact || ""),
            notes: String(e.notes || ""),
            sourceUrl: item.url,
            sourceTitle: title || item.name,
            sourceSnippet: item.snippet || "",
            rawText: text,
            extractedJson: JSON.stringify(e)
          }
        });
      }
    } catch (err: any) {
      console.log(`Skip (error): ${item.url} :: ${err?.message || err}`);
    }
  }

  console.log("Ingestion done.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
