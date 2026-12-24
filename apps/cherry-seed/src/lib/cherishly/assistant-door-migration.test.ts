import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  join(process.cwd(), "db/migrations/0046_assistant_door_parity.sql"),
  "utf8",
);
const mandateMigration = readFileSync(
  join(process.cwd(), "db/migrations/0053_preserve_say_yes.sql"),
  "utf8",
);
const grants = migration.slice(migration.lastIndexOf("grant execute on function"));

describe("the database side of the assistant home door", () => {
  it("lets anon assistant keys reach withdraw_like and show_profile", () => {
    expect(grants).toContain("public.turn_back_on(text, text)");
    expect(grants).toContain("public.withdraw_knock(text, text)");
    expect(grants).toContain("to anon, authenticated");
  });

  it("keeps home-session authorization and its audit service-role only", () => {
    expect(migration).toContain("create table private.assistant_home_audit");
    expect(migration).toMatch(
      /grant execute on function[\s\S]*prepare_assistant_home_operation\(text, text\)[\s\S]*finish_assistant_home_operation\(uuid, text, text, text\)[\s\S]*to service_role/,
    );
    expect(migration).toContain(
      "perform private.require_may(a, 'post_lights', 'manage the profile home')",
    );
  });

  it("lets a key make the first profile without the mandate (no household exists yet)", () => {
    expect(migration).toMatch(
      /if p_operation <> 'create-profile' then\s+perform private\.require_may\(a, 'post_lights', 'manage the profile home'\);\s+end if;/,
    );
  });

  it("gives finish_wizard a key only for the first-profile path", () => {
    expect(migration).toContain("p_edit_light_id text default null, p_key text default null");
    expect(migration).toContain("private.setup_household_assistant(a, p_household)");
    expect(migration).toContain("return public.turn_on_light(p_light, p_key)");
  });

  it("restores the say-yes permission and keeps the shared daily limit", () => {
    expect(mandateMigration).toContain("'say_yes', coalesce(m.say_yes, true)");
    expect(mandateMigration).toContain("'knocks_per_day', private.daily_limit(person)");
    expect(mandateMigration).toContain(
      "'limit_fixed', private.ext_daily_limit(person) is not null",
    );
  });

  it("records blocks and reports with the door that made them", () => {
    expect(migration).toContain("alter table public.blocks add column via");
    expect(migration).toContain("alter table public.reports add column via");
    expect(migration).toMatch(
      /insert into public\.blocks \(household_id, blocked_household_id, blocked_by, via\)[\s\S]*?values \(me\.household_id, p_household_id, me\.id, a\.door\)/,
    );
    expect(migration).toMatch(
      /insert into public\.reports \([\s\S]*?kind, via\)[\s\S]*?kind, a\.door\)/,
    );
  });
});

describe("the person's own signatures stay closed to visitors", () => {
  const split = readFileSync(
    join(process.cwd(), "db/migrations/0052_person_signatures_stay_closed.sql"),
    "utf8",
  );

  it("gives block_household and finish_wizard a key-only signature with no default key", () => {
    expect(split).toContain(
      "create function public.block_household(p_household_id text, p_key text) returns jsonb",
    );
    expect(split).toContain("p_household jsonb, p_light jsonb, p_edit_light_id text, p_key text");
  });

  it("keeps the keyless signatures for signed-in people only", () => {
    expect(split).toMatch(
      /revoke all on function public\.block_household\(text\), public\.finish_wizard\(jsonb, jsonb, text\)\s+from public, anon;/,
    );
    expect(split).toMatch(
      /grant execute on function public\.block_household\(text\), public\.finish_wizard\(jsonb, jsonb, text\)\s+to authenticated;/,
    );
  });
});
