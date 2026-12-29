import { useState, type RefObject } from "react";
import { AllowButton } from "@/components/OwnAccount";
import { SupportEmail } from "@/components/SupportEmail";
import { openerProps, useFocusMoves } from "@/components/confirm-focus";
import { appName } from "@/config/settings";
import {
  deleteAccount,
  leaveCherishly,
  lookAtLeaving,
  type Done,
  type LeavingLook,
} from "@/lib/cherishly/api";

// The end of an account (issue #333). A member whose profile is theirs alone has two ways: leaving, with
// the profile and the chats in their own account, or deleting everything. Somebody who shares a profile
// can only delete their login: the profile and its chats belong to the others too.

type Way = "leave" | "delete";
type Props = {
  householdId: string | null;
  /** nobody else with a login is in the profile */
  alone: boolean;
  hasProfile: boolean;
  busy: boolean;
  /** Runs the last step; when it worked it says `text` and goes to the front page. */
  end: (run: () => Promise<Done>, text: string) => Promise<Done>;
};

export function LeaveOrDelete({ householdId, alone, hasProfile, busy, end }: Props) {
  const [open, setOpen] = useState<Way | null>(null);
  const [look, setLook] = useState<LeavingLook | null>(null);
  const [error, setError] = useState("");
  const question = useFocusMoves(open ?? "") as RefObject<HTMLDivElement>;

  const ask = async (way: Way) => {
    setOpen(way);
    setLook(null);
    setError("");
    const seen = await lookAtLeaving(way === "leave");
    if (seen.ok) setLook(seen.look);
    else setError(seen.error);
  };
  const run = async (way: Way) => {
    const done = await (way === "leave"
      ? end(
          () => leaveCherishly(householdId),
          `You have left ${appName()}. Your profile and your chats are in your account${look?.home ? ` at ${look.home}` : ""}.`,
        )
      : end(() => deleteAccount(householdId), "Everything is deleted."));
    // the home wants to hear it from its owner once more
    if (!done.ok && done.code === "no_permission")
      setLook((now) => now && { ...now, reason: "no_permission" });
  };
  const close = () => setOpen(null);

  if (!hasProfile || !alone)
    return <DeleteLogin shared={hasProfile} busy={busy} end={end} householdId={householdId} />;

  const answer = (way: Way) =>
    error ? (
      <>
        <p role="alert">{error}</p>
        <Buttons yes="Try again" no="Back" busy={busy} onYes={() => void ask(way)} onNo={close} />
      </>
    ) : !look ? (
      <p>One moment</p>
    ) : way === "leave" ? (
      <Leaving
        look={look}
        busy={busy}
        again={() => void ask(way)}
        yes={() => void run(way)}
        no={close}
      />
    ) : (
      <Deleting look={look} busy={busy} yes={() => void run(way)} no={close} />
    );

  return (
    <>
      <div className="pl-danger-zone">
        <h3>Leave {appName()}</h3>
        <p className="pl-fine">
          Your login and everything {appName()} keeps are deleted, and your profile and your chats
          stay in your own account.
        </p>
        <div className="pl-leaving" aria-live="polite">
          {open === "leave" ? (
            <div className="pl-leaving" ref={question} tabIndex={-1}>
              {answer("leave")}
            </div>
          ) : (
            <button
              type="button"
              className="pl-btn pl-btn-ghost pl-btn-sm"
              disabled={busy}
              {...openerProps("leave")}
              onClick={() => void ask("leave")}
            >
              Leave {appName()}
            </button>
          )}
        </div>
      </div>
      <div className="pl-danger-zone">
        <h3>Delete everything</h3>
        <p className="pl-fine">
          Your login, your profile with its pictures and videos, your chats and the backup copy are
          deleted, here and in your own account.
        </p>
        <div className="pl-leaving" aria-live="polite">
          {open === "delete" ? (
            <div className="pl-leaving" ref={question} tabIndex={-1}>
              {answer("delete")}
            </div>
          ) : (
            <button
              type="button"
              className="pl-btn pl-btn-danger pl-btn-sm"
              disabled={busy}
              {...openerProps("delete")}
              onClick={() => void ask("delete")}
            >
              Delete everything
            </button>
          )}
        </div>
      </div>
    </>
  );
}

function Buttons({
  yes,
  no,
  busy,
  danger = false,
  onYes,
  onNo,
}: {
  yes: string;
  no: string;
  busy: boolean;
  danger?: boolean;
  onYes: () => void;
  onNo: () => void;
}) {
  return (
    <div className="pl-row">
      <button
        type="button"
        className={`pl-btn pl-btn-sm ${danger ? "pl-btn-danger" : "pl-btn-primary"}`}
        disabled={busy}
        onClick={onYes}
      >
        {busy ? "One moment" : yes}
      </button>
      <button
        type="button"
        className="pl-btn pl-btn-ghost pl-btn-sm"
        disabled={busy}
        onClick={onNo}
      >
        {no}
      </button>
    </div>
  );
}

/** What a member reads before leaving: where everything stays, and how they get in without this app. */
function Leaving({
  look,
  busy,
  again,
  yes,
  no,
}: {
  look: LeavingLook;
  busy: boolean;
  again: () => void;
  yes: () => void;
  no: () => void;
}) {
  const home = look.home ?? "your account's home";
  if (look.reason) return <NotYet look={look} home={home} busy={busy} again={again} no={no} />;
  return (
    <>
      <p>
        Your profile and your chats stay in your account at <strong>{home}</strong>. Nobody sees you
        on {appName()} any more, and your likes, your intimate tags,{" "}
        {look.own ? "and your assistant address" : "your assistant address and your backup copy"}{" "}
        are deleted.
      </p>
      <h4>How you get in from another app</h4>
      {look.email ? (
        <ol>
          <li>In the other app, sign in with the account you already have and choose {home}.</li>
          <li>
            On the page of {home}, choose "Forgot?" and enter <strong>{look.email}</strong>.
          </li>
          <li>You get a code by email. Enter it and choose a password.</li>
        </ol>
      ) : (
        <p>
          In the other app, sign in with the account you already have. On the page of {home} you use
          your own password, the same as when you allowed {appName()}.
        </p>
      )}
      <p className="pl-fine">
        Write down {look.email ? "both, the name and the email address" : "the name of this home"}:
        after you leave, {appName()} does not know {look.email ? "them" : "it"} any more. If you
        come back, choose "I already have a dating profile from another app", and your chats come
        with you.
      </p>
      <Buttons yes={`Yes, leave ${appName()}`} no="Stay" busy={busy} danger onYes={yes} onNo={no} />
    </>
  );
}

/** Why somebody cannot leave now, and what they can do about it. */
function NotYet({
  look,
  home,
  busy,
  again,
  no,
}: {
  look: LeavingLook;
  home: string;
  busy: boolean;
  again: () => void;
  no: () => void;
}) {
  const back = (
    <button type="button" className="pl-btn pl-btn-ghost pl-btn-sm" onClick={no}>
      Back
    </button>
  );
  switch (look.reason) {
    case "copies_waiting":
      return (
        <>
          <p>
            You cannot leave yet: some of your messages are still on their way to your account. Try
            again in a minute. If this stays, write to <SupportEmail />.
          </p>
          <Buttons yes="Try again" no="Back" busy={busy} onYes={again} onNo={no} />
        </>
      );
    case "no_permission":
      return (
        <>
          <p>
            You cannot leave yet: {appName()} has to bring your last messages into your account and
            take itself off the list of apps there. Allow it once more, then leave.
          </p>
          <Allow look={look} />
          {back}
        </>
      );
    case "no_email":
      return (
        <>
          <p>
            You cannot leave yet: your login has no email address, so you could not get into your
            account afterwards. Write to <SupportEmail /> and we help you.
          </p>
          {back}
        </>
      );
    case "address_taken":
      return (
        <>
          <p>
            You cannot leave yet: another account at {home} already has your email address, so you
            could not get into this one afterwards. Write to <SupportEmail /> and we help you.
          </p>
          {back}
        </>
      );
    default:
      return (
        <>
          <p>
            You cannot leave with your profile and your chats, because they are not in an account of
            your own. You can only delete everything.
          </p>
          {back}
        </>
      );
  }
}

function Allow({ look }: { look: LeavingLook }) {
  if (!look.own) return null;
  return (
    <>
      <div>
        <AllowButton account={look.own} />
      </div>
      <p className="pl-fine">
        You cannot get into your account any more? Write to <SupportEmail />.
      </p>
    </>
  );
}

function Deleting({
  look,
  busy,
  yes,
  no,
}: {
  look: LeavingLook;
  busy: boolean;
  yes: () => void;
  no: () => void;
}) {
  if (look.own && look.reason === "no_permission")
    return (
      <>
        <p>
          {appName()} needs your permission once more before it can delete your profile and your
          chats in your account. Your login is still here. Allow it, then delete everything.
        </p>
        <Allow look={look} />
        <button type="button" className="pl-btn pl-btn-ghost pl-btn-sm" onClick={no}>
          Back
        </button>
      </>
    );
  return (
    <>
      <p>People you wrote with keep the text of your chats, without your name.</p>
      {look.elsewhere ? (
        <p>
          Other apps can use this account too. Your profile and your chats are gone there as well.
        </p>
      ) : null}
      <p>You cannot undo this.</p>
      <Buttons yes="Yes, delete everything" no="Keep it" busy={busy} danger onYes={yes} onNo={no} />
    </>
  );
}

/** Without a profile, or with one that others go on with. */
function DeleteLogin({
  shared,
  busy,
  end,
  householdId,
}: Pick<Props, "busy" | "end" | "householdId"> & { shared: boolean }) {
  const [sure, setSure] = useState(false);
  const question = useFocusMoves(sure ? "delete-login" : "") as RefObject<HTMLDivElement>;
  return (
    <div className="pl-danger-zone">
      <h3>Delete account</h3>
      <p className="pl-fine">
        {shared
          ? "Your login and your assistant address are deleted. The shared profile and its chats stay with the others, and what you wrote there no longer says that it was you. The profile is hidden until one of them shows it again."
          : "Removes you and everything you wrote: your login, your messages and your assistant address."}
      </p>
      {sure ? (
        <div ref={question} tabIndex={-1} aria-label="Delete your account?" role="group">
          <Buttons
            yes="Yes, delete my account"
            no="Keep it"
            busy={busy}
            danger
            onYes={() => void end(() => deleteAccount(householdId), "Your account is deleted.")}
            onNo={() => setSure(false)}
          />
        </div>
      ) : (
        <button
          type="button"
          className="pl-btn pl-btn-danger pl-btn-sm"
          disabled={busy}
          {...openerProps("delete-login")}
          onClick={() => setSure(true)}
        >
          Delete account
        </button>
      )}
    </div>
  );
}
