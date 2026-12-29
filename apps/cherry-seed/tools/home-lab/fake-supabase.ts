/**
 * A small in-memory stand-in for Cherishly's Supabase project, for the home lab only. It answers the
 * PostgREST requests supabase-js makes (select, insert, upsert, update, delete with the filters the
 * Edge Functions use), the auth user lookup, and a few named database functions. It exists so the
 * real Edge Function code can run against a real home without any real database.
 */
export type Row = Record<string, unknown>;
export type Rpc = (args: Row, db: FakeSupabase) => unknown;

const KEYS: Record<string, string[]> = {
  odp_managed_accounts: ["user_id"], odp_profile_links: ["household_id"], odp_member_links: ["person_id"],
  people: ["id"], households: ["id"], listings: ["id"], accounts: ["user_id"],
};

const json = (value: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(status === 204 ? null : JSON.stringify(value), { status, headers: { "content-type": "application/json", ...headers } });

function parseList(text: string): string[] {
  return text.replace(/^\(|\)$/g, "").split(",").map((part) => part.replace(/^"|"$/g, ""));
}

function matches(row: Row, column: string, filter: string): boolean {
  const value = row[column];
  const negate = filter.startsWith("not.");
  const body = negate ? filter.slice(4) : filter;
  const dot = body.indexOf(".");
  const op = body.slice(0, dot);
  const operand = body.slice(dot + 1);
  let result: boolean;
  if (op === "eq") result = String(value) === operand;
  else if (op === "neq") result = String(value) !== operand;
  else if (op === "is") result = operand === "null" ? value === null || value === undefined : String(value) === operand;
  else if (op === "in") result = parseList(operand).includes(String(value));
  else if (op === "cs") result = Array.isArray(value) && parseList(operand.replace(/^\{|\}$/g, "")).every((item) => (value as unknown[]).map(String).includes(item));
  else if (op === "cd") result = Array.isArray(value) && (value as unknown[]).every((item) => parseList(operand.replace(/^\{|\}$/g, "")).includes(String(item)));
  else throw new Error(`The fake database does not know the filter ${op}`);
  return negate ? !result : result;
}

export class FakeSupabase {
  tables: Record<string, Row[]> = {};
  rpcs: Record<string, Rpc> = {
    // The lab's synthetic gallery represents pictures the database has already approved.
    gate_owner_pictures: ({ p_items }) =>
      (p_items as { cid: string }[]).map(({ cid }) => ({ cid, visible: true, not_shown: null })),
  };
  /** Every request, for assertions: method, table or function, and the body. */
  log: { method: string; target: string; body?: unknown }[] = [];
  users = new Map<string, { id: string; email: string; email_confirmed_at: string }>();

  table(name: string): Row[] { return this.tables[name] ??= []; }

  private pk(table: string): string[] { return KEYS[table] ?? ["id"]; }

  private select(table: string, params: URLSearchParams): Row[] {
    let rows = this.table(table).filter((row) => {
      for (const [column, filter] of params) {
        if (["select", "order", "limit", "offset", "on_conflict", "columns"].includes(column)) continue;
        if (!matches(row, column, filter)) return false;
      }
      return true;
    });
    const order = params.get("order");
    if (order) {
      for (const item of order.split(",").reverse()) {
        const [column, direction] = item.split(".");
        const sign = direction === "desc" ? -1 : 1;
        rows = [...rows].sort((a, b) => {
          const x = a[column!] as never, y = b[column!] as never;
          if (x === y) return 0;
          if (x === null || x === undefined) return -1 * sign;
          if (y === null || y === undefined) return 1 * sign;
          return (x < y ? -1 : 1) * sign;
        });
      }
    }
    const limit = params.get("limit");
    return limit ? rows.slice(0, Number(limit)) : rows;
  }

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const method = request.method;
    if (url.pathname === "/auth/v1/user") {
      const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /i, "");
      const user = this.users.get(token);
      return user ? json(user) : json({ message: "invalid token" }, 401);
    }
    const rpc = /^\/rest\/v1\/rpc\/(.+)$/.exec(url.pathname)?.[1];
    if (rpc) {
      const args = await request.json().catch(() => ({})) as Row;
      this.log.push({ method, target: `rpc:${rpc}`, body: args });
      const run = this.rpcs[rpc];
      if (!run) return json({ message: `The fake database has no function ${rpc}` }, 404);
      try { return json(run(args, this) ?? null); }
      catch (error) { return json({ message: (error as Error).message }, 400); }
    }
    const table = /^\/rest\/v1\/([a-z_]+)$/.exec(url.pathname)?.[1];
    if (!table) return json({ message: `Unexpected request ${url.pathname}` }, 404);
    const body = method === "GET" || method === "DELETE" ? undefined : await request.json().catch(() => undefined);
    this.log.push({ method, target: table, body });
    const prefer = request.headers.get("prefer") ?? "";
    const wantsRows = prefer.includes("return=representation");
    if (method === "GET") {
      const rows = this.select(table, url.searchParams);
      if ((request.headers.get("accept") ?? "").includes("vnd.pgrst.object"))
        return rows.length === 1 ? json(rows[0]) : json({ code: "PGRST116", message: "Expected one row" }, 406);
      return json(rows);
    }
    if (method === "POST") {
      const items = (Array.isArray(body) ? body : [body]) as Row[];
      const out: Row[] = [];
      const key = this.pk(table);
      for (const item of items) {
        const existing = this.table(table).find((row) => key.every((k) => row[k] === item[k]));
        const conflict = url.searchParams.get("on_conflict");
        if (existing && prefer.includes("resolution=merge-duplicates")) { Object.assign(existing, item); out.push(existing); continue; }
        const unique = (table === "odp_managed_accounts" ? ["user_id", "did", "handle"] : key).some((k) =>
          item[k] != null && this.table(table).some((row) => row[k] === item[k]));
        if (unique || existing) return json({ code: "23505", message: "duplicate key value" }, 409);
        void conflict;
        const row = { ...item }; this.table(table).push(row); out.push(row);
      }
      return wantsRows ? json(Array.isArray(body) ? out : out[0], 201) : json(null, 201);
    }
    if (method === "PATCH") {
      const rows = this.select(table, url.searchParams);
      for (const row of rows) Object.assign(row, body);
      return wantsRows ? json(rows) : json(null, 204);
    }
    if (method === "DELETE") {
      const rows = new Set(this.select(table, url.searchParams));
      this.tables[table] = this.table(table).filter((row) => !rows.has(row));
      return json(null, 204);
    }
    return json({ message: "Unsupported method" }, 405);
  }
}
