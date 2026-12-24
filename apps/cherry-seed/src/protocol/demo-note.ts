import { appName } from "@/config/settings";

// The sentence every assistant tool description ends with. One text for the tools of this module
// and of the extensions, which cannot import protocol/mcp (it builds its tool list from them).
// "Fictional sample" is the label the site shows; "example": true is the field an assistant reads.
export const DEMO = `${appName()} is in alpha: a profile with "example": true (the site shows it as "Fictional sample") is made up, nobody is behind it, nobody is active there and it cannot receive likes or messages, and its data may be wiped.`;
