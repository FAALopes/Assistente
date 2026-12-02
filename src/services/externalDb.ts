import { Pool } from 'pg';

// Read-only access to the databases of the user's other apps, for "Enviar para Claude".
// The safety does not rest on this code: each URL below must belong to a Postgres user that can
// only SELECT (and not from the tables holding passwords/tokens). The checks here are a second line.

const SOURCES: Record<string, { label: string; env: string; about: string }> = {
  manager: {
    label: 'Manager',
    env: 'MANAGER_RO_DATABASE_URL',
    about: 'App de gestão das empresas (funcionários, salários, clientes, fornecedores, faturas, bancos, CRM, propostas...).',
  },
};

const MAX_ROWS = 200;
const MAX_CHARS = 60000;
const pools = new Map<string, Pool>();

export function listSources(): { key: string; label: string; about: string }[] {
  return Object.entries(SOURCES)
    .filter(([, s]) => !!process.env[s.env])
    .map(([key, s]) => ({ key, label: s.label, about: s.about }));
}

function pool(source: string): Pool {
  const s = SOURCES[source];
  const url = s && process.env[s.env];
  if (!s || !url) throw new Error(`Fonte de dados desconhecida ou não configurada: ${source}`);
  let p = pools.get(source);
  if (!p) {
    p = new Pool({ connectionString: url, max: 2, idleTimeoutMillis: 30000, connectionTimeoutMillis: 10000 });
    p.on('error', (e) => console.error(`[externalDb:${source}]`, e.message));
    pools.set(source, p);
  }
  return p;
}

async function readOnly<T>(source: string, fn: (q: (sql: string, params?: unknown[]) => Promise<any>) => Promise<T>): Promise<T> {
  const client = await pool(source).connect();
  try {
    await client.query('BEGIN TRANSACTION READ ONLY');
    await client.query("SET LOCAL statement_timeout = '15s'");
    return await fn((sql, params) => client.query(sql, params as any[]));
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    client.release();
  }
}

/** Tables this user may read, each with its readable columns: "tabela (~N linhas): col tipo, ..." */
export async function describeTables(source: string): Promise<string> {
  return readOnly(source, async (q) => {
    const r = await q(`
      SELECT c.table_name, c.column_name, c.data_type, COALESCE(s.n_live_tup, 0) AS n
      FROM information_schema.columns c
      LEFT JOIN pg_stat_user_tables s ON s.schemaname = c.table_schema AND s.relname = c.table_name
      WHERE c.table_schema = 'public'
        AND has_column_privilege(current_user, quote_ident(c.table_schema) || '.' || quote_ident(c.table_name), c.column_name, 'SELECT')
      ORDER BY c.table_name, c.ordinal_position`);
    const by = new Map<string, { n: number; cols: string[] }>();
    for (const row of r.rows) {
      const t = by.get(row.table_name) || { n: Number(row.n), cols: [] };
      t.cols.push(`${row.column_name} ${shortType(row.data_type)}`);
      by.set(row.table_name, t);
    }
    return [...by.entries()].map(([name, t]) => `${name} (~${t.n} linhas): ${t.cols.join(', ')}`).join('\n');
  });
}

function shortType(t: string): string {
  return t.replace('character varying', 'text').replace('timestamp without time zone', 'timestamp')
    .replace('timestamp with time zone', 'timestamptz').replace('double precision', 'float');
}

/** Runs one SELECT and returns the rows as text (at most MAX_ROWS). */
export async function runSelect(source: string, sqlIn: string): Promise<string> {
  const sql = String(sqlIn || '').trim().replace(/;+\s*$/, '');
  if (!/^(select|with)\b/i.test(sql)) throw new Error('Só são aceites consultas SELECT (ou WITH ... SELECT).');
  if (sql.includes(';')) throw new Error('Uma consulta de cada vez (sem ";").');
  return readOnly(source, async (q) => {
    const r = await q(`SELECT * FROM (${sql}) AS _q LIMIT ${MAX_ROWS + 1}`);
    const more = r.rows.length > MAX_ROWS;
    const rows = r.rows.slice(0, MAX_ROWS);
    if (rows.length === 0) return '(0 linhas)';
    let out = JSON.stringify(rows, (_k, v) => (typeof v === 'bigint' ? v.toString() : Buffer.isBuffer(v) ? `<${v.length} bytes>` : v));
    if (out.length > MAX_CHARS) out = `${out.slice(0, MAX_CHARS)}\n[resultado cortado aos ${MAX_CHARS} caracteres: pede menos colunas ou filtra mais]`;
    return `${rows.length} linha(s)${more ? ` (há mais: só as primeiras ${MAX_ROWS}; filtra ou agrega)` : ''}:\n${out}`;
  });
}
