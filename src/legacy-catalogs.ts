import type { DatabaseSync } from 'node:sqlite';
import type { PoolClient } from 'pg';
import { locales, messages } from './catalogs/v1/index.js';
import { group, positive } from './legacy-snapshot.js';
import { digest, type Mode, type Report } from './legacy-report.js';

function fingerprint(locale: string, seed: Record<string, string>) {
  return digest([locale, Object.keys(seed).sort().map(key => [key, seed[key]])]);
}

export async function importCatalogs(db: PoolClient, source: DatabaseSync, mode: Mode, report: Report) {
  const catalogs = group(source.prepare('SELECT ui,locale,key,message,reviewed FROM messages').all(), 'ui');
  await db.query(mode === 'apply' ? 'BEGIN' : 'BEGIN READ ONLY');
  if (mode === 'apply') await db.query('LOCK TABLE legacy_catalogs IN SHARE ROW EXCLUSIVE MODE');
  const { rows } = await db.query('SELECT ui,locale,messages,digest FROM legacy_catalogs');
  const existing = new Map(rows.map(row => [row.ui, row]));
  for (const [ui, items] of catalogs) {
    const prior = existing.get(ui);
    existing.delete(ui);
    const locale = locales.find(tag => tag === items[0].locale);
    const seed: Record<string, string> = {};
    const valid = items.every(({ key, message, reviewed, locale: tag }) => {
      if (tag !== locale || reviewed !== 1 || typeof key !== 'string' || !Object.hasOwn(messages.en, key) ||
          Object.hasOwn(seed, key) || typeof message !== 'string' || !message.trim() ||
          message.includes('\0') || message.length > 4000) return false;
      seed[key] = message;
      return true;
    });
    if (!positive(ui) || !locale || !valid) {
      report.invalid('catalogs');
      continue;
    }
    report.catalogs.source++;
    const hash = fingerprint(locale, seed);
    if (prior && !prior.digest?.equals(fingerprint(prior.locale, prior.messages))) {
      report.reject('catalogs', 'conflict');
    } else if (prior?.digest.equals(hash)) {
      report.catalogs.skipped++;
    } else if (mode === 'reconcile') {
      report.reject('catalogs', 'difference');
    } else {
      report.catalogs.accepted++;
      if (mode === 'apply') await db.query(`INSERT INTO legacy_catalogs(ui,locale,messages,digest) VALUES ($1,$2,$3,$4)
        ON CONFLICT (ui) DO UPDATE SET locale=excluded.locale,messages=excluded.messages,digest=excluded.digest`,
      [ui, locale, seed, hash]);
    }
  }
  if (mode === 'reconcile') for (const row of existing.values()) if (row.digest) report.missing++;
  await db.query('COMMIT');
}
