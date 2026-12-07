import 'dotenv/config';
import { setDefaultResultOrder } from 'node:dns';
import { neon } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-http';
import * as schema from './schema/index.js';

setDefaultResultOrder('ipv4first');

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error('DATABASE_URL must be set before initializing the database.');
}

const sql = neon(databaseUrl);
export const db = drizzle(sql, { schema });
