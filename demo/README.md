# Two homes and three apps

Run the fictional Open Dating Protocol demo with Docker Compose and OpenSSL on Linux or WSL.

```bash
bash demo/run.sh
```

The script opens no public ports. It creates a Docker network with no outbound access, two Spaces servers with separate databases and keys, two account and directory services, and a private identity directory. The first run may fetch the pinned images and build the local identity directory image. Each run removes only its own randomly named test containers, network, and volumes.

| App in the lab | Home used at sign-up |
| --- | --- |
| Cherishly | Open Dating Protocol |
| City Walks | Open Dating Protocol |
| World Hangouts | Open Meet |

Each app creates a fictional profile with a listing and a test image on its default home. The owners share those profiles with the other two apps. Each app finds the approved links in the homes’ directories and uses its own signed credentials to read the profiles from the servers that store them.

The demo checks that all three apps read all three profiles, listings, and photos. It also checks that City Walks needs a separate authenticated owner session to edit a profile created through Cherishly. After the edit, all three apps read the new version. When the owner withdraws access from World Hangouts, its directory link disappears and the home refuses to give that app a new read credential.

The lab runs the real Spaces servers and the real Open Dating Protocol directory service. The three apps are test clients driven by the same script. Adult eligibility uses a fictional test service, and the write uses a native owner session. This exercise does not deploy three public dating apps or prove a browser sign-in flow, disaster recovery, or expiry of a read credential issued before revocation.
