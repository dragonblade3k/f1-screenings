import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { requireAdmin } from "./admin";

// requireAdmin is the whole of the mutation surface's access control. There is
// no middleware: every api/admin route calls this first by convention, so what
// this function returns is the only thing standing between a form POST and a
// write. It had no tests, which made it the one piece of the repo where the
// rule and the only check of the rule were the same four lines.
//
// Two of the cases below are not obvious from reading it, and both are the
// reason the function is shaped the way it is rather than the obvious way.
//
// The first is that the public-only gate has to beat a correct token, not sit
// after it. Invariant 5 says the deployed copy serves read paths only, and the
// reason given there is that the admin pages are server components that query
// Prisma directly and only these routes ever checked a token. A gate that let a
// correct token through would make the hosted ADMIN_TOKEN, if one were ever set
// there, the single thing holding the unreviewed queue closed.
//
// The second is the `!token` guard. Without it an unset ADMIN_TOKEN and a
// request sending no header compare the empty string against the empty string,
// which is equal, and the caller is authorized. That is the failure mode of a
// misconfigured deploy rather than of an attack, and it is silent: nothing in
// the response distinguishes "your token was right" from "neither of us had
// one". The guard is what makes a missing token fail closed.
const ENV_KEYS = ["PUBLIC_ONLY", "ADMIN_TOKEN"] as const;

let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = {};
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  for (const k of ENV_KEYS) delete process.env[k];
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

function post(headers: Record<string, string> = {}): Request {
  return new Request("https://example.test/api/admin/approve", { method: "POST", headers });
}

describe("requireAdmin, the public-only gate", () => {
  it("refuses every caller on a public-only deployment", () => {
    process.env.PUBLIC_ONLY = "1";
    process.env.ADMIN_TOKEN = "s3cret";

    const res = requireAdmin(post());
    expect(res?.status).toBe(404);
  });

  // The order matters, not just the outcome. A gate placed after the token
  // check would publish the mutation surface to anyone holding the token, and
  // invariant 5 is explicit that these routes are meant to be absent from the
  // deployment rather than merely guarded on it.
  it("refuses a caller holding the correct token, so the gate is not an auth fallback", () => {
    process.env.PUBLIC_ONLY = "1";
    process.env.ADMIN_TOKEN = "s3cret";

    const res = requireAdmin(post({ "x-admin-token": "s3cret" }));
    expect(res?.status).toBe(404);
  });

  // 404 rather than 401 is deliberate: on the public host these routes are not
  // meant to exist, and 401 would confirm to a prober that they do and that a
  // token would open them.
  it("reports the route as absent rather than as unauthorized", () => {
    process.env.PUBLIC_ONLY = "1";

    const res = requireAdmin(post());
    expect(res?.status).not.toBe(401);
    expect(res?.status).toBe(404);
  });
});

describe("requireAdmin, the token check", () => {
  it("allows a request carrying the configured token", () => {
    process.env.ADMIN_TOKEN = "s3cret";

    expect(requireAdmin(post({ "x-admin-token": "s3cret" }))).toBeNull();
  });

  it("refuses a request that sends no token header", () => {
    process.env.ADMIN_TOKEN = "s3cret";

    const res = requireAdmin(post());
    expect(res?.status).toBe(401);
  });

  it("refuses a request whose token does not match", () => {
    process.env.ADMIN_TOKEN = "s3cret";

    const res = requireAdmin(post({ "x-admin-token": "wrong" }));
    expect(res?.status).toBe(401);
  });

  // The comparison is exact on purpose, and a later rewrite reaching for a
  // friendlier one would widen what counts as the token.
  it("refuses a token differing only in case", () => {
    process.env.ADMIN_TOKEN = "s3cret";

    expect(requireAdmin(post({ "x-admin-token": "S3CRET" }))?.status).toBe(401);
  });

  it("refuses a token with whitespace inside it", () => {
    process.env.ADMIN_TOKEN = "s3cret";

    expect(requireAdmin(post({ "x-admin-token": "s3 cret" }))?.status).toBe(401);
  });

  // Surrounding whitespace is the exception, and it is not this function being
  // lax. The Fetch spec has the Headers layer strip leading and trailing
  // whitespace from a header value, so a padded token has already become the
  // bare token by the time requireAdmin reads it: there is nothing here to
  // tighten, and adding a trim would suggest otherwise. Pinned because the
  // asymmetry with the case above is surprising enough to be worth writing
  // down, and because it is the kind of thing a reader assumes the wrong way
  // round. Inner whitespace, above, survives and is a real mismatch.
  it("accepts a token sent with padding, because the headers layer has already stripped it", () => {
    process.env.ADMIN_TOKEN = "s3cret";

    const req = post({ "x-admin-token": " s3cret " });
    expect(req.headers.get("x-admin-token")).toBe("s3cret");
    expect(requireAdmin(req)).toBeNull();
  });
});

// The cases the `!token` guard exists for. Each of these would authorize the
// caller on a comparison alone.
describe("requireAdmin, when no admin token is configured", () => {
  it("refuses a request that sends no token header, rather than matching empty against empty", () => {
    const res = requireAdmin(post());
    expect(res?.status).toBe(401);
  });

  it("refuses a request sending an empty token header", () => {
    const res = requireAdmin(post({ "x-admin-token": "" }));
    expect(res?.status).toBe(401);
  });

  it("refuses when ADMIN_TOKEN is set to the empty string", () => {
    process.env.ADMIN_TOKEN = "";

    const res = requireAdmin(post({ "x-admin-token": "" }));
    expect(res?.status).toBe(401);
  });
});

describe("requireAdmin, how it reads its environment", () => {
  // Both values are read per call rather than captured once. This is what lets
  // one process answer differently as its configuration changes, and a later
  // hoist of either into a module-level const would be invisible in review and
  // would pin the gate to whatever the environment held at import time.
  it("re-reads PUBLIC_ONLY on each call rather than capturing it at import", () => {
    process.env.ADMIN_TOKEN = "s3cret";
    const allowed = post({ "x-admin-token": "s3cret" });

    expect(requireAdmin(allowed)).toBeNull();

    process.env.PUBLIC_ONLY = "1";
    expect(requireAdmin(allowed)?.status).toBe(404);

    delete process.env.PUBLIC_ONLY;
    expect(requireAdmin(allowed)).toBeNull();
  });

  it("re-reads ADMIN_TOKEN on each call rather than capturing it at import", () => {
    process.env.ADMIN_TOKEN = "first";
    expect(requireAdmin(post({ "x-admin-token": "first" }))).toBeNull();

    process.env.ADMIN_TOKEN = "second";
    expect(requireAdmin(post({ "x-admin-token": "first" }))?.status).toBe(401);
    expect(requireAdmin(post({ "x-admin-token": "second" }))).toBeNull();
  });

  // This pins the current contract rather than endorsing it. PUBLIC_ONLY is
  // documented as "1" and is set to "1" on the deployment, and only that exact
  // value turns the gate on: the values below leave the whole admin surface
  // readable. That is a fail-open default, and widening what counts as on is a
  // change to the contract that belongs in its own commit with its own
  // decision behind it, not slipped in under a test. What the test buys today
  // is that the narrowness is now written down and deliberate, so a deploy
  // setting PUBLIC_ONLY=true can be recognised as misconfigured rather than
  // assumed safe.
  it("treats only the exact value 1 as public-only", () => {
    process.env.ADMIN_TOKEN = "s3cret";
    const allowed = post({ "x-admin-token": "s3cret" });

    for (const value of ["true", "yes", "on", "1 ", " 1", "TRUE", "0", ""]) {
      process.env.PUBLIC_ONLY = value;
      expect(requireAdmin(allowed), `PUBLIC_ONLY=${JSON.stringify(value)}`).toBeNull();
    }

    process.env.PUBLIC_ONLY = "1";
    expect(requireAdmin(allowed)?.status).toBe(404);
  });
});
