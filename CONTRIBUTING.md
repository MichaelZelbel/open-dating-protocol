# Contributing

Thank you for helping with the Open Dating Protocol. This page says how to report a problem, how to propose a change and how to check your work.

## Report a bug

Open an issue with the "Something is broken" form. Say what happened, what you did just before and what you expected.

Everything you write in an issue or pull request is public. Take keys, passwords, tokens and real personal data out of anything you paste. A problem that someone could misuse (for example one that could expose a private profile, a photo or an account) never goes in a public issue. Write to support@opendatingprotocol.com instead. See [SECURITY.md](SECURITY.md).

## Change the sample app

Cherry Seed (`apps/cherry-seed/`) is copied here from the app it was made from, so a change made in that folder would be lost with
the next copy. Found a bug in it, or want to improve it? Open an issue here and say what should be different; a patch in the
issue is welcome. We make the change at the source, and it arrives here with the next copy. How the app is started and installed
(`deploy/cherry-seed/`, `deploy/self-host/`) lives in this repository, so a pull request works for that.

## Propose a protocol change

Open an issue first, with the "Protocol change" form, and wait for a reply before you write the change. This saves you work if the idea does not fit.

A protocol change updates all of these together, in one pull request:

- the specification in `spec/`
- the Lexicons in `lexicons/`
- the examples in `spec/examples/`
- the JSON Schemas in `spec/`
- the log in `spec/CHANGES.md`

## Check your work

The repository's own checks run on every push and pull request (`.github/workflows/check.yml`). To run the main ones yourself, from the repository root:

```
python3 -m pip install 'jsonschema==4.25.1'
python3 -m unittest discover -s tests -v
python3 tests/check-space-lexicon.py
bash tests/check-compose.sh
bash tests/check-home-ports.sh
node --test deploy/authority-service/membership-store.test.mjs deploy/authority-service/profile-directory.test.mjs
node --test deploy/standby-service/seal.test.mjs deploy/standby-service/store.test.mjs
node --test tools/account-migration/migrate.test.mjs
```

The example loader test needs its packages first:

```
(cd deploy/authority-service && npm ci --omit=dev --ignore-scripts)
node --test deploy/authority-service/examples.test.mjs
```

`.github/workflows/check.yml` also checks the shell scripts, the JSON files and the record Lexicons. Read it for the full list.

## Only fictional data

Fixtures, examples and tests use made-up people only. Never add real people, real photos, real keys or real server details, even for a quick test.

## License

By sending a contribution you agree that it is licensed under the Apache License 2.0, as section 5 of the license says. There is no separate contributor agreement to sign.

## Conduct

Please follow the [Code of Conduct](CODE_OF_CONDUCT.md).
