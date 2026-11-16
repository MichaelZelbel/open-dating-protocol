# Open Dating Protocol: draft 0.1

This draft describes how independent dating apps could share a person's dating profile while the person chooses their own AT Protocol host. It is a proposal, not an implemented or stable protocol.

## Goals

1. A person chooses their AT Protocol account host and can use the same dating profile with more than one participating app.
2. Each app can offer its own matching, community, and moderation without taking ownership of the source profile.
3. A person can stop sharing a profile and move their account to another compatible host.
4. Sensitive dating information is not placed in the public AT Protocol repository or firehose.

## Roles

- **Person:** controls an AT Protocol account identified by a DID.
- **PDS:** hosts that person's account and, once supported, their permissioned Spaces records.
- **Space authority:** the DID that controls a space. Its PDS can keep a member list and grant access. A space can also delegate access decisions to a managing app.
- **Writer list:** the space authority's `listWriters` method lists accounts with records in the space. It is the starting point for discovery, not a dating search engine.
- **Optional app index:** an app may build richer search and matching from records it is allowed to read. No single index run by this project is required.
- **Client:** an app such as Cherishly that reads and edits records with the person's permission.

A standard Spaces-capable PDS can host the authority for a basic member space. No one needs a special PDS build merely to use an Open Dating Protocol client once their host supports the needed Spaces features.

## Profile record

The [draft schema](profile.schema.json) covers the smallest useful profile: display name, introduction, broad region, languages, interests, relationship intent, and whether it represents one person or a group. The [example](examples/profile.json) uses fictional data. Exact field names and AT Protocol Lexicons may change after the Spaces beta.

The record lives under the account that writes it. The author DID, not a client account ID or PDS hostname, identifies the owner. Clients must preserve unknown optional fields when editing a profile so they do not erase another client's data.

Exact location, legal name, date of birth, identity documents, age verification results, private messages, and contact details are outside this profile draft. A client must not put them in a public record as a shortcut. Age checks and private messaging need separate designs.

## Group profiles

A group profile may represent a couple or a larger group. Each represented adult must actively agree before the group profile is shown. Revoking that agreement must hide the group profile until it is corrected. The mechanism for recording consent, handling a departing member, and moving a group profile between hosts is unresolved; group profiles must not go live on the strength of this draft alone.

## Access and discovery

Profiles are intended for permissioned Spaces records, not public AT Protocol records. A client must request access through the space authority and the account holder where required. It must show who can see the profile and let the person stop sharing it. Search results may show only records the requester is allowed to read. The space authority's `listWriters` method can provide a raw list; an app may build its own search on top.

A dating app can reject or hide profiles under its own safety rules. That does not change the person's source record. A service may keep the minimum temporary index needed for discovery, but it must not treat that copy as the canonical profile.

## Portability and deletion

Participating clients must use AT Protocol identity and record addresses rather than lock a profile to one app's user ID. They must support accounts on compatible PDS hosts, not only hosts run by Cherishly or the protocol project.

When an owner deletes a profile or revokes access, participating clients must stop serving it and purge their indexes and caches. They must reconcile when offline and document any retention needed for safety or law. This is a rule for compliant clients, not a technical guarantee that all copies vanish. A client that has already downloaded data, a screenshot, or a backup may retain a copy. Access revocation may also take time to propagate; the beta's actual behavior must be measured before promises are made.

Moving an AT Protocol account between PDS hosts should preserve its DID and records when the relevant migration path and backup are available. Availability after an abrupt host failure cannot be promised without verified backups and recovery.

## Interoperability and versioning

1. A compatible client must accept accounts from any PDS that supports the required AT Protocol and Spaces features.
2. A compatible client must read the same profile fields with the same meaning, regardless of which client wrote them.
3. Optional fields are allowed. A client must ignore unfamiliar optional fields and preserve them when editing.
4. A breaking change requires a new protocol version and a migration path.
5. The final record names must use AT Protocol Lexicons under a domain controlled by the neutral protocol project. This draft does not claim a namespace we do not own.

## Work needed before version 1

- Validate Spaces beta behavior, schema syntax, access revocation, and account migration against the released implementation.
- Choose a neutral domain and register namespaced Lexicons.
- Define group-member consent and revocation.
- Define photo storage and removal without exposing sensitive data publicly.
- Choose an initial Spaces policy and show two independent clients reading the same profile. Decide whether richer search needs an app index.
- Test two independent PDS hosts and two independent clients on the same profile.
- Set retention and safety rules that a real service can enforce.

## Upstream references

- [AT Protocol Lexicons](https://atproto.com/specs/lexicon)
- [AT Protocol self-hosting](https://atproto.com/guides/self-hosting)
- [Spaces public beta schedule](https://atproto.com/blog/getting-ready-for-the-spaces-public-beta)
- [Spaces proposal](https://github.com/bluesky-social/proposals/blob/main/0016-permissioned-data/README.md)
