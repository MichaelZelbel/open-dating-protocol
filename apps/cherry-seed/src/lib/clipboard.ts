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

// Hands a link to the device's share sheet where there is one, else copies it. Closing the sheet
// is a choice, not a failure, so it does not fall back to copying.
export async function shareOrCopy(
  url: string,
): Promise<"shared" | "cancelled" | "copied" | "failed"> {
  if (typeof navigator.share === "function") {
    try {
      await navigator.share({ url });
      return "shared";
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return "cancelled";
    }
  }
  return (await copyText(url)) ? "copied" : "failed";
}
