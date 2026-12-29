import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { isPublicOnly } from "./deployment";

// isPublicOnly is the whole of invariant 5 on the three /admin pages. They are
// server components, so there is no handler in front of them and no token
// anywhere in their path: each one calls this function and then notFound(),
// and that call is the only thing keeping the unreviewed queue, rawText
// included, off the public host.
//
// Until now the rule was pinned only through requireAdmin, in admin.test.ts.
// That covers the api/admin routes, which is the other caller, but it is not
// the same pin. requireAdmin owns a token check as well, and if its gate were
// ever inlined there as its own `process.env.PUBLIC_ONLY === "1"` -- which is
// a plausible tidy-up, since it would delete an import for a one-line
// function -- then this function could be loosened or deleted with every test
// in the repo still green and the three pages open. The pages' own gate is
// tested here, at the function the pages actually call.
const KEY = "PUBLIC_ONLY";

let saved: string | undefined;

beforeEach(() => {
  saved = process.env[KEY];
  delete process.env[KEY];
});

afterEach(() => {
  if (saved === undefined) delete process.env[KEY];
  else process.env[KEY] = saved;
});

describe("isPublicOnly", () => {
  // The development default. Ingestion and curation both run with the variable
  // unset, and an admin surface that disappeared locally would be noticed
  // immediately; it is the reverse direction that is silent.
  it("answers false when the variable is unset, so the admin pages render locally", () => {
    expect(isPublicOnly()).toBe(false);
  });

  it("answers true for the exact value the deployment sets", () => {
    process.env[KEY] = "1";

    expect(isPublicOnly()).toBe(true);
  });

  // The same narrowness admin.test.ts pins one caller over, written down here
  // at the definition because this is where a reader looks to find out what
  // counts as on. Every value below leaves the whole admin surface readable,
  // which makes this a fail-open default: a deploy that sets PUBLIC_ONLY=true
  // is misconfigured and nothing reports it. Pinning the contract is not
  // endorsing it. Widening what counts as on is a decision with its own
  // consequences for anyone whose environment already holds one of these, so
  // it belongs in its own commit rather than slipped in under a test.
  it("treats only the exact value 1 as public-only", () => {
    for (const value of ["true", "yes", "on", "TRUE", "0", "", " 1", "1 ", "01"]) {
      process.env[KEY] = value;
      expect(isPublicOnly(), `PUBLIC_ONLY=${JSON.stringify(value)}`).toBe(false);
    }
  });

  // Read per call, not captured at import. A hoist into a module-level const
  // would be invisible in review and would pin the gate to whatever the
  // environment held when the module first loaded, which for a long-lived
  // server process is once per deploy rather than once per request.
  it("re-reads the environment on each call rather than capturing it at import", () => {
    expect(isPublicOnly()).toBe(false);

    process.env[KEY] = "1";
    expect(isPublicOnly()).toBe(true);

    delete process.env[KEY];
    expect(isPublicOnly()).toBe(false);
  });
});
