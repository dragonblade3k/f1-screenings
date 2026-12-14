import { describe, it, expect } from "vitest";
import { describeDatabaseUrl } from "./dbUrl";

// The shape .env.example documents, with a password that is not a word so a
// leak of any part of it is visible in the assertion.
const POOLED =
  "postgresql://postgres.abcdefgh:pAssw0rd-xyz@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?pgbouncer=true";
const DIRECT =
  "postgresql://postgres:pAssw0rd-xyz@db.abcdefgh.supabase.co:5432/postgres";

describe("describeDatabaseUrl", () => {
  it("keeps the host, the port and the database name", () => {
    expect(describeDatabaseUrl(POOLED)).toBe(
      "postgresql://aws-0-ap-south-1.pooler.supabase.com:6543/postgres"
    );
  });

  // The whole point of the function. Every other case here is a way this one
  // could be got round.
  it("drops the password", () => {
    expect(describeDatabaseUrl(POOLED)).not.toContain("pAssw0rd-xyz");
  });

  it("drops the username too, so no part of the userinfo survives", () => {
    expect(describeDatabaseUrl(POOLED)).not.toContain("postgres.abcdefgh");
  });

  it("drops the query string", () => {
    expect(describeDatabaseUrl(POOLED)).not.toContain("pgbouncer");
  });

  // Which of the two a process picked up is the question the log line exists to
  // answer, and the port is what answers it.
  it("tells the pooled connection from the direct one", () => {
    expect(describeDatabaseUrl(POOLED)).toContain(":6543");
    expect(describeDatabaseUrl(DIRECT)).toContain(":5432");
    expect(describeDatabaseUrl(DIRECT)).not.toContain("pooler");
  });

  it("describes a URL that states no port", () => {
    expect(describeDatabaseUrl("postgresql://u:p@localhost/f1dev")).toBe(
      "postgresql://localhost/f1dev"
    );
  });

  it("describes a URL that names no database", () => {
    expect(describeDatabaseUrl("postgresql://u:p@localhost:5432")).toBe(
      "postgresql://localhost:5432"
    );
  });

  it("answers null for an unset or blank variable", () => {
    expect(describeDatabaseUrl(undefined)).toBeNull();
    expect(describeDatabaseUrl(null)).toBeNull();
    expect(describeDatabaseUrl("")).toBeNull();
    expect(describeDatabaseUrl("   ")).toBeNull();
  });

  // A password carrying one of these makes `new URL` throw, so the unparseable
  // branch is reached by an ordinary connection string rather than by nonsense.
  // Echoing the input there would print the password in full, which is why it
  // reports the failure instead.
  it.each(["/", "#", "?"])(
    "does not echo a connection string whose password contains %s",
    (ch) => {
      const url = `postgresql://postgres:pAssw0rd${ch}xyz@db.abcdefgh.supabase.co:5432/postgres`;
      const got = describeDatabaseUrl(url);
      expect(got).toBe("unparseable");
      expect(got).not.toContain("pAssw0rd");
    }
  );

  // The same three characters in a password whose leading run reads as a port
  // number. `new URL` does not throw on these: it ends the authority at the
  // punctuation mark, takes the username for the host and those digits for the
  // port, and leaves the "@" and the real host in the path, query or fragment.
  // So the branch above is reached or missed on nothing more than whether the
  // password happens to start with digits, and when it is missed the
  // description names the credential as the server it connected to.
  it.each(["/", "#", "?"])(
    "refuses a parse that read a password containing %s as the host and port",
    (ch) => {
      const url = `postgresql://postgres.abcdefgh:1234${ch}xyz@aws-0-ap-south-1.pooler.supabase.com:6543/postgres`;
      const got = describeDatabaseUrl(url);
      expect(got).toBe("unparseable");
      expect(got).not.toContain("1234");
      expect(got).not.toContain("postgres.abcdefgh");
    }
  );

  // The "/" case of the above, stated as the leak it is rather than as a wrong
  // host. Every character of the connection string came back, so the log line
  // held the password in full, which is the outcome the unparseable branch was
  // written to prevent.
  it("does not reproduce its input when a digit-led password contains a slash", () => {
    const url =
      "postgresql://postgres.abcdefgh:1234/abc@aws-0-ap-south-1.pooler.supabase.com:6543/postgres";
    expect(describeDatabaseUrl(url)).not.toBe(url);
    expect(describeDatabaseUrl(url)).not.toContain("1234/abc");
  });

  // Same cut-short authority, reached through the username instead. Here there
  // is no port at all, so the password survived into the description without
  // needing to begin with a digit.
  it("refuses a parse that read a username containing a slash as the host", () => {
    const url = "postgresql://pos/tgres:pAssw0rd-xyz@db.abcdefgh.supabase.co:5432/postgres";
    const got = describeDatabaseUrl(url);
    expect(got).toBe("unparseable");
    expect(got).not.toContain("pAssw0rd-xyz");
  });

  it("does not echo prose", () => {
    expect(describeDatabaseUrl("set me in .env")).toBe("unparseable");
  });

  // An unescaped "@" inside a password parses, and the authority has to be read
  // from the last one rather than the first, or the password lands in the host.
  it("reads the host past an unescaped @ in the password", () => {
    const got = describeDatabaseUrl("postgresql://postgres:pAssw0rd@xyz@dbhost:5432/postgres");
    expect(got).toBe("postgresql://dbhost:5432/postgres");
    expect(got).not.toContain("pAssw0rd");
  });

  it("surrounding whitespace does not make a URL unparseable", () => {
    expect(describeDatabaseUrl("  postgresql://u:p@localhost:5432/f1dev  ")).toBe(
      "postgresql://localhost:5432/f1dev"
    );
  });
});
