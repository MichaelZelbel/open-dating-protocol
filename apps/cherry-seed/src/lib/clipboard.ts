// Copies text and says whether it worked. The browser may refuse after the call returns
// (permission denied, no secure context), so the answer comes from the promise, not from try/catch.
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
