// Plain words for text that comes from the database or the protocol (activity lines, refusals).
// The code, the routes and the stored text still use the protocol's own words (light, knock,
// porch, street); a person reads ordinary dating-app words: profile, like, account, Browse.
// Older activity rows are stored with the old words, so they are changed on the way to the screen.
const RULES: [RegExp, string][] = [
  [
    /\bTurn on a light of your own first: knocking shows you to the other side\./g,
    "Create a profile of your own first: liking shows you to the other side.",
  ],
  [/\bTurn on your first light to set one up\./g, "Create your first profile to set one up."],
  [
    /\bYour (?:household|profile) already knocked on this light\./g,
    "You already liked this profile.",
  ],
  [/\bknock on your own light\b/g, "like your own profile"],
  [/\bThe (?:household|profile) you knocked on answers\b/g, "The profile you liked answers"],
  [/\bYou already have a porch\b/g, "You already have an account"],
  [/\bYou have no porch yet\b/g, "You have no profile yet"],
  [/\bSet up the porch\b/g, "Created the profile"],
  [/\bchanged the porch\b/g, "changed the account"],
  [/\bjoined the porch\b/g, "joined the account"],
  [/\bleft the porch\. Your lights are off\./g, "left. Your profiles are hidden."],
  [/\bTurned on a light\b/g, "Created a profile"],
  [/\bTurned off a light\b/g, "Hid a profile"],
  [/\bTurned a light back on\b/g, "Showed a profile again"],
  [/\bConfirmed a light is still on\b/g, "Confirmed a profile is still visible"],
  [/\bwrote a light\b/g, "created a profile"],
  [/\bKnocked on (.+?)'s light\b/g, "Liked $1's profile"],
  [/\bknocked on (.+?)'s light\b/g, "liked $1's profile"],
  [/\bis already door open\b/g, "is already a match"],
  [/\b([A-Z][^.]*?) knocked\./g, "$1 liked your profile."],
  [/\bon the street\b/g, "in Browse"],
  [/\bon Your porch\b/g, "in Your account"],
  [/\bon your (?:own )?porch\b/g, "in your account"],
  [/\bYour household\b/g, "Your account"],
  [/\bknock on\b/g, "like"],
  [/\bYour porch\b/g, "Your account"],
  [/\b(?:your|the|a) porch\b/g, "your account"],
  [/\bLights\b/g, "Profiles"],
  [/\blights\b/g, "profiles"],
  [/\bLight\b/g, "Profile"],
  [/\blight\b/g, "profile"],
  [/\bKnocking\b/g, "Liking"],
  [/\bknocking\b/g, "liking"],
  [/\bknocked on\b/g, "liked"],
  [/\bknocked\b/g, "liked"],
  [/\bKnocks\b/g, "Likes"],
  [/\bknocks\b/g, "likes"],
  [/\bKnock\b/g, "Like"],
  [/\bknock\b/g, "like"],
  [/\bstreet\b/g, "Browse"],
];

export function plainText(text: string): string {
  let out = text;
  for (const [pattern, replacement] of RULES) out = out.replace(pattern, replacement);
  return out;
}
