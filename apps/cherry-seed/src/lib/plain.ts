// Plain words for text that comes from the database or the protocol (activity lines, refusals).
// The code, the routes and the stored text still use the protocol's own words (listing, like,
// account, browse); a person reads ordinary dating-app words: profile, like, account, Browse.
const RULES: [RegExp, string][] = [
  [
    /\bTurn on a listing of your own first: liking shows you to the other side\./g,
    "Create a profile of your own first: liking shows you to the other side.",
  ],
  [/\bTurn on your first listing to set one up\./g, "Create your first profile to set one up."],
  [
    /\bYour (?:household|profile) already liked on this listing\./g,
    "You already liked this profile.",
  ],
  [/\blike on your own listing\b/g, "like your own profile"],
  [/\bThe (?:household|profile) you liked on answers\b/g, "The profile you liked answers"],
  [/\bYou have no account yet\b/g, "You have no profile yet"],
  [/\bSet up the account\b/g, "Created the profile"],
  [/\bleft the account\. Your listings are off\./g, "left. Your profiles are hidden."],
  [/\bTurned on a listing\b/g, "Created a profile"],
  [/\bTurned off a listing\b/g, "Hid a profile"],
  [/\bTurned a listing back on\b/g, "Showed a profile again"],
  [/\bConfirmed a listing is still on\b/g, "Confirmed a profile is still visible"],
  [/\bwrote a listing\b/g, "created a profile"],
  [/\bLiked on (.+?)'s listing\b/g, "Liked $1's profile"],
  [/\bliked on (.+?)'s listing\b/g, "liked $1's profile"],
  [/\bis already matched\b/g, "is already a match"],
  [/\b([A-Z][^.]*?) liked\./g, "$1 liked your profile."],
  [/\bon the browse\b/g, "in Browse"],
  [/\bon Your account\b/g, "in Your account"],
  [/\bon your (?:own )?account\b/g, "in your account"],
  [/\bYour household\b/g, "Your account"],
  [/\blike on\b/g, "like"],
  [/\b(?:your|the|a) account\b/g, "your account"],
  [/\bListings\b/g, "Profiles"],
  [/\blistings\b/g, "profiles"],
  [/\bListing\b/g, "Profile"],
  [/\blisting\b/g, "profile"],
  [/\bliked on\b/g, "liked"],
  [/\bbrowse\b/g, "Browse"],
];

export function plainText(text: string): string {
  let out = text;
  for (const [pattern, replacement] of RULES) out = out.replace(pattern, replacement);
  return out;
}
