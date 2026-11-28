/**
 * A closed, local test network (the open-dating-protocol lab) has private names and addresses,
 * which the checks below exist to refuse. `ODP_LAB_MODE=true` relaxes exactly those two checks
 * (the name and the address) and moves the identity directory to `ODP_PLC_URL`. It is refused
 * unless the database is the lab's own fake one, so it cannot be switched on by mistake in production.
 */
export function labMode(): boolean {
  if (Deno.env.get("ODP_LAB_MODE") !== "true") return false;
  // Only the lab's own fake database (https://supabase.test) is accepted next to the flag.
  let host = "";
  try { host = new URL(Deno.env.get("SUPABASE_URL") ?? "").hostname; } catch { /* no database address */ }
  if (host !== "supabase.test") throw new Error("Lab mode is only for the closed lab, never next to a real database");
  return true;
}

/** Where account identities are looked up. */
export function plcDirectory(): string {
  return labMode() ? (Deno.env.get("ODP_PLC_URL") ?? "http://plc:3000").replace(/\/$/, "") : "https://plc.directory";
}

/**
 * The kept demo copies a member's sign-in between its three instances (demo/kept-bridge.mjs); this switches on the
 * one operation those copies need. Off unless the demo sets it, and only ever next to the lab's own database.
 */
export function identityBridge(): boolean {
  return labMode() && Deno.env.get("ODP_DEMO_IDENTITY_BRIDGE") === "true";
}
