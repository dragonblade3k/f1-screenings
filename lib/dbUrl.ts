// What may be said out loud about the database this process connects to.
//
// `lib/prisma.ts` printed `process.env.DATABASE_URL` itself at module load,
// unconditionally, from the first commit onwards. That variable is a Postgres
// connection string and it carries the credentials inside it,
// `postgresql://USER:PASSWORD@HOST:6543/postgres`, as `.env.example` spells
// out. The module is imported by every server component and every api route,
// and the public pages are `dynamic = "force-dynamic"`, so the line ran on
// each cold start of the deployed app and wrote the password for the hosted
// database into the platform's function logs, where it stays for as long as
// the logs are kept and is readable by anyone who can read them.
//
// The line was worth having, which is why it survived: local development and
// the deployment point at the same hosted database, and `prisma migrate` needs
// the direct connection on 5432 while the runtime needs the pooler on 6543, so
// which URL a process actually picked up is a real question that DEPLOY.md
// warns about twice. The answer to it is the host, the port and the database
// name. None of the answer is the password.

/**
 * A one line description of a connection string that carries no credentials,
 * or null when there is nothing to describe.
 *
 * The username is dropped along with the password. It is not a secret in the
 * same way, but on a hosted Postgres it encodes the project rather than
 * anything a reader of a log needs, and the host already says which server
 * this is. Dropping both means there is no case where half of the userinfo
 * survives. The query string goes too: the pooled and direct connections are
 * already told apart by their port, and options are not worth the risk of
 * printing one that turns out to carry a secret.
 *
 * A value that does not parse is reported as unparseable rather than echoed.
 * That is the case this function exists for rather than an afterthought. A
 * password containing an unescaped "/", "#" or "?" makes `new URL` throw, so
 * the strings that fail to parse are not strange ones, they are ordinary
 * connection strings whose password happens to contain a punctuation mark, and
 * echoing the input on failure would print those in full.
 *
 * The same three characters are also the reason a parse that succeeded is not
 * trusted on its own; see the check on the authority below. Whether such a
 * password throws or parses turns on nothing more than whether the digits
 * before the punctuation mark happen to read as a port number, so both
 * outcomes are the same ordinary connection string and both are refused with
 * the same word.
 */
export function describeDatabaseUrl(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim();
  if (!v) return null;

  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return "unparseable";
  }

  // A successful parse is not on its own evidence that the host came from where
  // the host is written. `new URL` ends the authority at the first "/", "?" or
  // "#", which in a connection string whose userinfo carries one of those falls
  // before the "@" that closes the userinfo. The authority is then cut short:
  // the username is read as the host, whatever precedes the punctuation mark in
  // the password is read as the port, and the "@" with the real host behind it
  // lands in the path, the query or the fragment. That throws only when the
  // would-be port is not a number, so a password of "pAssw0rd/xyz" is refused
  // above while "1234/abc" parses, and describing the parse then reports the
  // credential as the server: for "/" the description is the input reproduced
  // character for character, password and all, which is precisely what the
  // branch above exists to avoid.
  //
  // The "@" is what gives it away. In a string this function can describe,
  // `new URL` has consumed that separator into the authority, so none can
  // remain behind it; one that does means the authority ended early and the
  // host and port are not the ones the string names. A database name or a
  // connection option holding a literal "@" is refused along with it, which is
  // the right way round for a helper whose one job is keeping a credential out
  // of a log.
  if ((u.pathname + u.search + u.hash).includes("@")) return "unparseable";

  const host = u.port ? `${u.hostname}:${u.port}` : u.hostname;
  // `pathname` on a Postgres URL is "/postgres"; the database is the rest.
  const database = u.pathname.replace(/^\//, "");
  return database ? `${u.protocol}//${host}/${database}` : `${u.protocol}//${host}`;
}
