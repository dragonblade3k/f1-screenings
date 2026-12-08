import { PrismaClient } from "@prisma/client";
import { describeDatabaseUrl } from "./dbUrl";

// Which database this process will talk to. Named by host, port and database
// name, so the pooled connection and the direct one are distinguishable, and
// never by the credentials the same string carries. This printed the whole of
// DATABASE_URL until lib/dbUrl.ts existed; that file says what went into the
// logs as a result.
console.log(
  "database:",
  describeDatabaseUrl(process.env.DATABASE_URL) ?? "DATABASE_URL is not set"
);

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: []
  });

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;
