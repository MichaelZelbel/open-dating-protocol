// What an assistant can never do, and why. The door guard (door-parity.test.ts) freezes this list
// and the /protocol page prints it, so a new entry is a decision in review, not an accident.
export const HUMAN_ONLY: Readonly<Record<string, string>> = {
  signUp: "It makes the account and takes the person's own date of birth and consent answers.",
  resendConfirmation: "It belongs to signing up.",
  signIn: "Signing in proves who the person is, by any method.",
  signOut: "It ends the person's own session in a browser.",
  signOutEverywhere: "It ends every session of the account, the assistant's key included.",
  requestPasswordReset: "Resetting a password is how a person proves they own the account.",
  setNewPassword: "Choosing a password is the person's own secret.",
  deleteAccount: "Deleting everything is the person's decision alone.",
  rotateKey: "A key cannot create or replace the key.",
  downloadRecoveryFile: "The recovery file opens the account without the person; it stays human.",
  verifyPerson: "Identity is verified by the person, not on their behalf.",
  setMandate: "What the assistant may do is the person's to decide, never the assistant's.",
  robotCheck: "The check exists to tell people from programs.",
};
