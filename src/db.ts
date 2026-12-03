// The only way the dashboard reads event data. Each query sees two pre-filtered views:
//   ev      = events of one project
//   project = that project's row
// and may not name the real tables, so a query cannot read another tenant's rows even if it forgets a WHERE.
// ?1 is the project id; pass your own parameters as ?2, ?3, ...

const SCOPE = "ev AS (SELECT * FROM events WHERE project_id = ?1), project AS (SELECT * FROM projects WHERE id = ?1)";
const FORBIDDEN = /\b(events|projects|sqlite_\w*|attach|pragma)\b|;/i;

export async function projectQuery<T = Record<string, unknown>>(
  db: D1Database, projectId: string, sql: string, ...params: unknown[]
): Promise<T[]> {
  if (!projectId) throw new Error("projectQuery: projectId is required");
  if (FORBIDDEN.test(sql)) throw new Error("projectQuery: use the ev and project views, not tables");
  const body = sql.trim();
  const full = /^with\s/i.test(body) ? `WITH ${SCOPE}, ${body.slice(5)}` : `WITH ${SCOPE} ${body}`;
  const { results } = await db.prepare(full).bind(projectId, ...params).all<T>();
  return results;
}

// Project names for the admin index. Cross-tenant on purpose: the admin token sees every project.
export async function listProjects(db: D1Database) {
  const { results } = await db.prepare("SELECT id, name FROM projects ORDER BY created_at").all<{ id: string; name: string }>();
  return results;
}

const randomHex = (bytes: number) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");

// Creates a project and its public key. The same setupKey always returns the same project, so retries are safe.
export async function setUpGame(db: D1Database, keys: KVNamespace, name: string, setupKey: string) {
  const find = () => db.prepare("SELECT id, name, public_key FROM projects WHERE setup_key = ?").bind(setupKey)
    .first<{ id: string; name: string; public_key: string }>();
  let row = await find();
  let created = false;
  if (!row) {
    const id = "p_" + randomHex(6), key = "pk_" + randomHex(18);
    const res = await db.prepare("INSERT INTO projects (id, name, created_at, public_key, setup_key) VALUES (?, ?, ?, ?, ?) ON CONFLICT (setup_key) DO NOTHING")
      .bind(id, name, Date.now(), key, setupKey).run();
    created = res.meta.changes === 1;
    row = await find();
    if (!row) throw new Error("setUpGame: project row missing after insert");
  }
  // Written on every call: if an earlier call died between D1 and KV, the retry repairs it.
  await keys.put(row.public_key, row.id);
  return { id: row.id, name: row.name, key: row.public_key, created };
}
