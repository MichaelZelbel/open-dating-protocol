# Journeys

What a person does with this repository today, and what the app check does with it. How to start things is
in `harness/RUNTIME.md`.

Cherry Seed is in `apps/cherry-seed/`, an export from the owner; `deploy/cherry-seed/up.sh` starts it. The
sections below describe what a developer or a person sees, never the code. Each journey asserts "at least
one", never an exact count of profiles. A report of PASS for an app that was not started, or for a stand-in
page, is always wrong: if the app cannot be started, report **INCOMPLETE** and say why.

## A developer starts the two-homes demo

1. From a clone, run `bash demo/run.sh` on a machine with Docker.
2. It ends with the scenario's own success message and exits 0, and nothing is left behind: no containers,
   no volumes, no temporary TLS files.

**What would make this fail:** a non-zero exit, a scenario error, or anything left running afterwards.

## A developer starts Cherry Seed

1. Run `bash deploy/cherry-seed/up.sh --name "Cherry Seed $PORT" --port $PORT` with a free port.
2. Within the boot time, `GET /` answers 200 and the page shows the instance's name.
3. The page offers a way to look at profiles and a way to create one; look at them, do not fill in a
   form with anything that looks like a real person.

**What would make this fail:** an error page, a page without the instance's name, or a start script that
needs a secret or a real server.

## A visitor sees only what the owner allowed

1. Open the app as a signed-out visitor.
2. Only the fictional demo profiles are shown, each marked as made up; no private or intimate profile and
   no media of a private profile is visible, and no like or message can be sent to a fictional profile.

**What would make this fail:** a private profile, an intimate profile or a private image shown to a
visitor, or a way to contact a fictional profile.
