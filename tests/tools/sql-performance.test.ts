import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import test from 'node:test';
import { collectSql } from './performance-sql.ts';
import { sqlFailures } from '../../scripts/performance-report.ts';
import type { Side } from './performance-spec.ts';

test('SQL budgets, S/M scaling and the issue #144 negative controls', async () => {
  const side: Side = { versions: {}, datasets: {}, results: [], controls: [] };
  await collectSql(side, ['sql', 'scaling'], false);
  const failures = sqlFailures(side);
  const report = { passed: failures.length === 0, ...side, failures };
  await mkdir('output/sql-profile', { recursive: true });
  await writeFile('output/sql-profile/report.json', JSON.stringify(report, null, 2) + '\n');
  console.log('SQL metrics, budgets and negative controls: output/sql-profile/report.json');
  assert.deepEqual(failures, []);
});
