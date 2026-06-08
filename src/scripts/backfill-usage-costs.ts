/**
 * Backfill costUsd for existing usage_events where the model wasn't in the
 * pricing table at tracking time (e.g. gemini-3-flash-preview, etc.),
 * and update the aggregated tenant_usage counters.
 *
 * Run:
 *   npx ts-node -r tsconfig-paths/register src/scripts/backfill-usage-costs.ts
 */

import { createConnection } from 'typeorm';

// Mirror of the pricing logic in usage-tracking.service.ts
const PRICES: Record<string, { input: number; output: number }> = {
  'gemini-3-flash-preview':         { input: 0.50, output: 3.00 },
  'gemini-3.1-flash-image-preview': { input: 0.50, output: 3.00 },
};

function computeCost(
  model: string,
  inputTokens: number | null,
  outputTokens: number | null,
): number {
  const price = PRICES[model];
  if (!price) return 0;

  const inTok = inputTokens ?? 0;
  const outTok = outputTokens ?? 0;
  if (inTok > 0 || outTok > 0) {
    return (inTok * price.input + outTok * price.output) / 1_000_000;
  }
  return 0;
}

async function main() {
  const conn = await createConnection({
    type: 'mysql',
    host: process.env.DB_HOST ?? 'localhost',
    port: parseInt(process.env.DB_PORT ?? '3306', 10),
    username: process.env.DB_USER ?? 'knowledge',
    password: process.env.DB_PASSWORD ?? 'knowledge',
    database: process.env.DB_NAME ?? 'knowledge_mvp',
  });

  const affectedModels = Object.keys(PRICES);

  // 1. Backfill usage_events
  const rows: Array<{
    id: string;
    model: string;
    inputTokens: number | null;
    outputTokens: number | null;
    orgId: string;
    totalTokens: number | null;
    creditsConsumed: number;
  }> = await conn.query(
    `SELECT id, model, orgId, inputTokens, outputTokens, totalTokens, creditsConsumed
     FROM usage_events
     WHERE model IN (?) AND costUsd = 0
       AND (inputTokens > 0 OR outputTokens > 0)`,
    [affectedModels],
  );

  console.log(`Found ${rows.length} usage_events rows to backfill`);

  let updated = 0;
  for (const row of rows) {
    const cost = computeCost(row.model, row.inputTokens, row.outputTokens);
    if (cost > 0) {
      await conn.query(`UPDATE usage_events SET costUsd = ? WHERE id = ?`, [cost, row.id]);
      updated++;
    }
  }

  console.log(`Backfilled ${updated} usage_events rows`);

  // 2. Recompute tenant_usage aggregates from the updated data
  const currentPeriod = (() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
  })();

  // Find which orgs had updates
  const affectedOrgs: Array<{ orgId: string }> = await conn.query(
    `SELECT DISTINCT orgId FROM usage_events WHERE model IN (?) AND costUsd > 0`,
    [affectedModels],
  );

  console.log(`Recomputing tenant_usage for ${affectedOrgs.length} org(s)`);

  for (const { orgId } of affectedOrgs) {
    // Sum up the current month's usage_events for this org
    const agg: Array<{
      totalCost: number;
      totalTokens: number;
      totalCredits: number;
    }> = await conn.query(
      `SELECT COALESCE(SUM(costUsd), 0) AS totalCost,
              COALESCE(SUM(totalTokens), 0) AS totalTokens,
              COALESCE(SUM(creditsConsumed), 0) AS totalCredits
       FROM usage_events
       WHERE orgId = ?
         AND createdAt >= ?`,
      [orgId, currentPeriod],
    );

    if (agg.length > 0) {
      const { totalCost, totalTokens, totalCredits } = agg[0];
      // Check if a row already exists for this org
      const existing: Array<{ id: string }> = await conn.query(
        `SELECT id FROM tenant_usage WHERE orgId = ?`,
        [orgId],
      );

      if (existing.length > 0) {
        await conn.query(
          `UPDATE tenant_usage
           SET usedCostUsd = ?, usedTokens = ?, usedCredits = ?, periodStart = ?
           WHERE id = ?`,
          [totalCost, totalTokens, totalCredits, currentPeriod, existing[0].id],
        );
      } else {
        await conn.query(
          `INSERT INTO tenant_usage (id, orgId, usedCostUsd, usedTokens, usedCredits, periodStart)
           VALUES (UUID(), ?, ?, ?, ?, ?)`,
          [orgId, totalCost, totalTokens, totalCredits, currentPeriod],
        );
      }
    }
  }

  console.log('Done');
  await conn.close();
}

main().catch((err) => {
  console.error('Backfill failed:', err);
  process.exit(1);
});
