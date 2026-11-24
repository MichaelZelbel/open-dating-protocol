# Journeys

What a person does with this repository today, and what the app check does with it. How to start things is
in `harness/RUNTIME.md`.

**Cherry Seed does not exist yet.** It arrives under `apps/cherry-seed/` as an export from the owner, and its
start script will be `deploy/cherry-seed/dev.sh <port>`. Until that script exists, the first section applies
and the check says so. Once it exists, the sections after it apply; they describe what a developer or a
person sees, never the code. Each journey asserts "at least one", never an exact count of profiles.

## Until Cherry Seed exists: there is no app to check

1. Look for `deploy/cherry-seed/dev.sh`. If it is not there, stop.
2. Report **INCOMPLETE**, with the reason "Cherry Seed is not in this checkout yet", and list what was
   checked instead: `python harness/ci.py` and, where Docker is available, `bash demo/run.sh`.
3. Do not start the authority service or a demo page and call it the app. Do not write a user interface to
   have something to check.

**What would make this fail:** a report of PASS for an app that was not started, or a stand-in page.

## A developer starts the two-homes demo

1. From a clone, run `bash demo/run.sh` on a machine with Docker.
2. It ends with the scenario's own success message and exits 0, and nothing is left behind: no containers,
   no volumes, no temporary TLS files.

**What would make this fail:** a non-zero exit, a scenario error, or anything left running afterwards.

## A developer starts Cherry Seed (once `deploy/cherry-seed/dev.sh` exists)

1. Run `bash deploy/cherry-seed/dev.sh $PORT` with a free port.
2. Within the boot time, `GET /` answers 200 and the page shows the instance's name.
3. The page offers a way to look at profiles and a way to create one; look at them, do not fill in a
   form with anything that looks like a real person.

**What would make this fail:** an error page, a page without the instance's name, or a start script that
needs a secret or a real server.

## A visitor sees only what the owner allowed (once Cherry Seed exists)

1. Open the app as a signed-out visitor.
2. Only the fictional demo profiles are shown, each marked as made up; no private or intimate profile and
   no media of a private profile is visible, and no like or message can be sent to a fictional profile.

**What would make this fail:** a private profile, an intimate profile or a private image shown to a
visitor, or a way to contact a fictional profile.
