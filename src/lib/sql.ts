import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync, SQLInputValue, SQLOutputValue } from "node:sqlite";
import pg from "pg";

/**
 * Camada unica de banco.
 *
 * - Com DATABASE_URL no .env (ex.: Supabase), usa Postgres.
 * - Sem DATABASE_URL, usa o SQLite local em dados/pega-oferta.db, como antes.
 *
 * O resto do sistema escreve SQL no estilo SQLite (placeholders "?",
 * INSERT OR IGNORE, REAL) e esta camada traduz para Postgres quando precisa.
 * Toda consulta e assincrona: sempre use await.
 */

export type Param = SQLInputValue;
export type Row = Record<string, SQLOutputValue>;

export interface RunResult {
  changes: number;
}

export interface Statement {
  get(...params: Param[]): Promise<Row | undefined>;
  all(...params: Param[]): Promise<Row[]>;
  run(...params: Param[]): Promise<RunResult>;
}

export interface Db {
  dialect: "sqlite" | "postgres";
  prepare(sql: string): Statement;
  /** Roda um ou mais comandos sem parametros (criacao de tabelas, migracoes). */
  exec(sql: string): Promise<void>;
}

// ---------------------------------------------------------------- SQLite

function criarSqlite(): Db {
  // Carregado so aqui: no Postgres o node:sqlite nem e aberto.
  const { DatabaseSync: Sqlite } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
  const dadosDir = path.join(process.cwd(), "dados");
  if (!fs.existsSync(dadosDir)) fs.mkdirSync(dadosDir, { recursive: true });
  const db: DatabaseSync = new Sqlite(path.join(dadosDir, "pega-oferta.db"));
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");

  return {
    dialect: "sqlite",
    prepare(sql) {
      const st = db.prepare(sql);
      return {
        get: async (...p) => st.get(...p) as Row | undefined,
        all: async (...p) => st.all(...p) as Row[],
        run: async (...p) => ({ changes: Number(st.run(...p).changes) }),
      };
    },
    async exec(sql) {
      db.exec(sql);
    },
  };
}

// -------------------------------------------------------------- Postgres

// COUNT(*) volta como bigint e SUM/AVG como numeric: no SQLite eram numeros.
pg.types.setTypeParser(20, (v) => Number(v));
pg.types.setTypeParser(1700, (v) => Number(v));

/** Troca "?" por $1, $2... (fora de strings) e INSERT OR IGNORE por ON CONFLICT DO NOTHING. */
export function traduzirParaPostgres(sql: string): string {
  let out = "";
  let n = 0;
  let emString = false;
  for (const ch of sql) {
    if (ch === "'") emString = !emString;
    if (ch === "?" && !emString) {
      n += 1;
      out += `$${n}`;
    } else {
      out += ch;
    }
  }
  if (/INSERT\s+OR\s+IGNORE\s+INTO/i.test(out)) {
    out = out.replace(/INSERT\s+OR\s+IGNORE\s+INTO/i, "INSERT INTO").replace(/;?\s*$/, " ON CONFLICT DO NOTHING");
  }
  return out;
}

/** Ajusta a criacao de tabelas: REAL vira DOUBLE PRECISION, ADD COLUMN nao falha se ja existir, PRAGMA some. */
export function traduzirDdlParaPostgres(sql: string): string {
  return sql
    .replace(/^\s*PRAGMA[^;]*;?/gim, "")
    .replace(/\bREAL\b/g, "DOUBLE PRECISION")
    .replace(/ADD COLUMN (?!IF NOT EXISTS)/gi, "ADD COLUMN IF NOT EXISTS ");
}

function converterParametro(v: Param): unknown {
  if (typeof v === "bigint") return v.toString();
  return v;
}

function criarPostgres(url: string): Db {
  const local = /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(url);
  const pool = new pg.Pool({
    connectionString: url,
    ssl: local ? undefined : { rejectUnauthorized: false },
    max: Number(process.env.DATABASE_POOL_MAX) || 5,
  });
  pool.on("error", (err) => console.error("[banco] erro numa conexao parada:", err.message));

  return {
    dialect: "postgres",
    prepare(sql) {
      const texto = traduzirParaPostgres(sql);
      const consultar = (p: Param[]) => pool.query(texto, p.map(converterParametro));
      return {
        get: async (...p) => (await consultar(p)).rows[0] as Row | undefined,
        all: async (...p) => (await consultar(p)).rows as Row[],
        run: async (...p) => ({ changes: (await consultar(p)).rowCount ?? 0 }),
      };
    },
    async exec(sql) {
      // Numa transacao com trava, para dois processos nao criarem as mesmas
      // tabelas ao mesmo tempo. Se falhar, desfaz e devolve a conexao limpa.
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(727274)");
        await client.query(traduzirDdlParaPostgres(sql));
        await client.query(TRANCAR_TABELAS);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
  };
}

/**
 * No Supabase, tabela sem RLS fica aberta para quem tem a chave publica do
 * projeto (Data API). O sistema entra como dono das tabelas, que ignora o RLS,
 * entao ligar o RLS sem nenhuma regra fecha a porta de fora sem afetar o app.
 */
const TRANCAR_TABELAS = `
DO $$
DECLARE t record;
BEGIN
  FOR t IN
    SELECT c.relname FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema() AND c.relkind = 'r'
      AND NOT c.relrowsecurity AND pg_get_userbyid(c.relowner) = current_user
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t.relname);
  END LOOP;
END $$;`;

// --------------------------------------------------------------- Abrir

const globalBanco = globalThis as typeof globalThis & { __pegaOfertaDb?: Db };

/** Abre o banco uma vez por processo (o Next recarrega modulos em dev). */
export function abrirBanco(): Db {
  if (globalBanco.__pegaOfertaDb) return globalBanco.__pegaOfertaDb;
  const url = process.env.DATABASE_URL?.trim();
  const db = url ? criarPostgres(url) : criarSqlite();
  globalBanco.__pegaOfertaDb = db;
  return db;
}
