# Two homes and three apps

Run the fictional Open Dating Protocol demo with Docker Compose, OpenSSL, Node and git on Linux or WSL.

```bash
bash demo/run.sh
```

The apps and homes publish no port; one loopback-only port is open briefly while the module cache is filled. The script creates a Docker network with no outbound access, two Spaces servers with separate databases and keys, two account and directory services, a private identity directory and three Cherry Seed instances. The first run may fetch the pinned images, build the local identity directory and Cherry Seed images, and fill a cache of the functions' modules in `~/.cache/odp-demo/deno` (a cache only; nothing is fetched while the demo runs). Each run removes only its own randomly named containers, networks, volumes and temporary files, and fails if anything of them is left.

| App in the lab | Purpose and look | Home used at sign-up |
| --- | --- | --- |
| Cherry Seed | dating, Cherry Seed look | Open Dating Protocol |
| City Walks | walking, harbour look | Open Dating Protocol |
| World Hangouts | hangouts, meadow look | Open Meet |

Each app is a real Cherry Seed instance from `apps/cherry-seed/` with its own database, auth, storage and functions, its own name, look and app id, and its own key and tokens at both homes. Each has a private network of its own; only its gateway and page are also on the lab network, where the homes reach them by name. The apps' functions run from the module cache on networks with no route out.

One member signs up in each app. The app opens the member's account and profile Space on its home, and the demo writes a fictional profile, listing and test image into it with that account's session, then shares the profile with all three apps. Each app's own functions read the homes' directories and its Browse lists the profiles of the other two apps, including the one that lives on the other home.

The demo checks that all three apps read all three profiles, listings, and photos with their own signed credentials, and that every app's Browse lists the other apps' profiles. It also checks that a read credential cannot write, and that a separate authenticated owner session edits the Cherry Seed member's profile; after the edit all three apps read the new version and the other two apps' databases hold it. When the owner withdraws access from World Hangouts, its directory link disappears, the home refuses to give that app a new read credential and its Browse drops the profile.

The lab runs the real Spaces servers, the real Open Dating Protocol directory service and the real apps' servers. Each home asks the app's own backend whether the signed-in member is an adult who consented. This exercise does not deploy public dating apps or prove a browser sign-in flow, email confirmation, disaster recovery, or expiry of a read credential issued before revocation.

## Keeping it up and tearing it down

The demo is a one-shot check, not a service: it does not stay up after the script ends, and nothing in it is reachable from a browser, since no port is published. To look at a running home or app in a browser, use `deploy/cherry-seed/up.sh` instead.

`demo/run.sh` removes everything it created when it exits, whether it passed, failed or was interrupted with Ctrl-C. To stop a run early, press Ctrl-C and wait for the script to finish; it takes the containers, networks, volumes and temporary files down itself. If the script was killed without a chance to clean up, list what is left with `docker ps --all --filter label=com.docker.compose.project` and remove it with `docker compose --project-name <name> down --volumes --remove-orphans`, where the names start with `odp-two-homes-`.
