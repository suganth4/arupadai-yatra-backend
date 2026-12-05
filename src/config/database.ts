import { PrismaPg } from "@prisma/adapter-pg";
import { env } from "prisma/config";
import { PrismaClient } from "../generated/prisma/client.ts";

const adapter = new PrismaPg({
  connectionString: env("DATABASE_URL"),
  max: 5,
  connectionTimeoutMillis: 15000,
});

export const prisma = new PrismaClient({
  adapter,
});
