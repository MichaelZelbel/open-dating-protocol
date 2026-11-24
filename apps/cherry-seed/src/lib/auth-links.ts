// The links in Cherishly's emails (confirm, reset) land on a page with the session or an error
// in the address. This reads the error Supabase puts there when a link was used already or has
// expired.
export function linkErrorOf(hash: string, search: string): string | null {
  const h = new URLSearchParams(hash.replace(/^#/, ""));
  const q = new URLSearchParams(search);
  return (
    h.get("error_description") ?? q.get("error_description") ?? h.get("error") ?? q.get("error")
  );
}
