import type { Miniflare } from 'miniflare';
import type { Database, DatabaseStatement } from '../../src/platform/environment.ts';

type NativeDatabase = Awaited<ReturnType<Miniflare['getD1Database']>>;
type NativeSession = ReturnType<NativeDatabase['withSession']>;
type NativeStatement = ReturnType<NativeDatabase['prepare']>;

// Keep SQL shape only. Never serialize bind values, SQL comments or literals.
function template(sql: string) {
  return sql.replace(/'(?:''|[^'])*'|"(?:""|[^"])*"|`[^`]*`|\[[^\]]*\]|--[^\r\n]*|\/\*[\s\S]*?\*\/|\b(?:0x[\da-f]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?)\b/gi,
    (token) => token.startsWith('--') || token.startsWith('/*') ? ' ' : '?'
  ).replace(/\s+/g, ' ').trim().slice(0, 1000);
}

type Query = { sql: string; rowsRead: number; rowsWritten: number; statements: number; plan: string[] };

// Diagnostic-only adapter. first() executes all() once to retain the D1 meta;
// prepare/bind and opening a logical session perform no database round trip.
export function sqlProfiler(database: NativeDatabase, diagnostic = false) {
  const originals = new WeakMap<DatabaseStatement, { sql: string; native: NativeStatement; bindings: unknown[] }>();
  const empty = () => ({ statements: 0, calls: 0, rowsRead: 0, rowsWritten: 0, sqlMs: 0, d1Ms: 0 });
  let metrics = empty();
  let missing = false;
  const queries = new Map<string, { summary: Query; representative: { sql: string; bindings: unknown[] }; cost: number }>();

  function record({ sql, bindings }: { sql: string; bindings: unknown[] }, result: { meta?: { rows_read: number; rows_written: number; duration: number } }) {
    const { rows_read, rows_written, duration } = result.meta ?? {};
    if (typeof rows_read !== 'number' || typeof rows_written !== 'number' || typeof duration !== 'number' ||
      !Number.isSafeInteger(rows_read) || rows_read < 0 || !Number.isSafeInteger(rows_written) || rows_written < 0 ||
      !Number.isFinite(duration) || duration < 0) {
      missing = true;
      throw new Error('D1 rows_read, rows_written or duration missing');
    }
    metrics.statements++;
    metrics.rowsRead += rows_read;
    metrics.rowsWritten += rows_written;
    metrics.sqlMs += duration;
    if (!diagnostic) return;
    const key = template(sql);
    const entry = queries.get(key) ?? { summary: { sql: key, rowsRead: 0, rowsWritten: 0, statements: 0, plan: [] }, representative: { sql, bindings }, cost: 0 };
    entry.summary.rowsRead += rows_read;
    entry.summary.rowsWritten += rows_written;
    entry.summary.statements++;
    if (rows_read + rows_written > entry.cost) {
      entry.representative = { sql, bindings };
      entry.cost = rows_read + rows_written;
    }
    queries.set(key, entry);
  }

  async function call<T>(run: () => Promise<T>) {
    metrics.calls++;
    const start = performance.now();
    try { return await run(); }
    catch (error) { missing = true; throw error; }
    finally { metrics.d1Ms += performance.now() - start; }
  }

  function wrap(target: Pick<NativeSession, 'prepare' | 'batch'>): Database {
    function prepare(sql: string, native = target.prepare(sql), bindings: unknown[] = []): DatabaseStatement {
      const original = { sql, native, bindings };
      async function execute<T>(method: 'all' | 'run') {
        const result = await call(() => native[method]<T>());
        record(original, result);
        return result;
      }
      const statement: DatabaseStatement = {
        bind: (...values) => prepare(sql, native.bind(...values), values),
        all: <T>() => execute<T>('all'),
        run: <T>() => execute<T>('run'),
        async first<T>(column?: string) {
          const row = (await execute<Record<string, unknown>>('all')).results[0];
          if (!row) return null;
          if (column === undefined) return row as T;
          if (!Object.hasOwn(row, column)) throw new Error('Unknown D1 column');
          return row[column] as T;
        }
      };
      originals.set(statement, original);
      return statement;
    }
    return {
      prepare,
      async batch<T>(statements: DatabaseStatement[]) {
        const entries = statements.map((statement) => {
          const entry = originals.get(statement);
          if (!entry) throw new Error('Unprofiled statement in D1 batch');
          return entry;
        });
        const results = await call(() => target.batch<T>(entries.map(({ native }) => native)));
        if (results.length !== entries.length) {
          missing = true;
          throw new Error('Incomplete D1 batch metadata');
        }
        results.forEach((result, index) => record(entries[index], result));
        return results;
      }
    };
  }

  return {
    db: { ...wrap(database), withSession: (...args: Parameters<NativeDatabase['withSession']>) => wrap(database.withSession(...args)) },
    snapshot() {
      if (missing) throw new Error('D1 call failed or did not return usable profiling metadata');
      return { ...metrics };
    },
    async diagnostics() {
      // Plans are best effort and run against the native session after sampling.
      // EXPLAIN does not replay the measured statement (including writes).
      const largest = [...queries.values()].sort((a, b) =>
        (b.summary.rowsRead + b.summary.rowsWritten) - (a.summary.rowsRead + a.summary.rowsWritten) ||
        b.summary.statements - a.summary.statements || a.summary.sql.localeCompare(b.summary.sql)
      ).slice(0, 10);
      for (const [index, { summary, representative: { sql, bindings } }] of largest.entries()) {
        if (index >= 4 || !/^\s*(SELECT|WITH|UPDATE|DELETE|INSERT)\b/i.test(sql)) continue;
        try {
          const { results } = await database.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...bindings).all<{ detail: string }>();
          summary.plan = results.slice(0, 8).map(({ detail }) => template(detail).slice(0, 240));
        } catch { /* Some native statements do not expose a plan. */ }
      }
      return largest.map(({ summary }) => summary);
    }
  };
}
