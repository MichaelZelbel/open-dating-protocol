# Moving an ODP dating profile to another PDS

The account DID and its Space records can move to another Spaces-capable PDS.
The account holder must keep an independent PLC recovery private key. The PDS
receives only its public `did:key` during signup. A host-held key alone does not
prove user control.

The following sequence was exercised on 16 November 2026 with two PDSs and a
third authority inside an isolated Docker network with a private PLC. It kept
the same account DID, profile, image and MP4, changed the DID document to the
new PDS and its signing/KEM keys, activated the destination, deactivated the
source, and read all three from another member's Space credential through the
new DID endpoint. No synthetic public PLC identifiers were created.

1. On the source PDS, export the public repo CAR with
   `com.atproto.sync.getRepo`. For each joined Space, export its private STAR
   with `com.atproto.space.getRepo` while signed in as the owner. Use
   `com.atproto.space.listBlobs` and `getBlob` to save every referenced blob
   byte for byte, with its CID and MIME type.
2. Ask the source PDS for a service-auth token scoped to
   `com.atproto.server.createAccount` for the destination PDS. Create the
   same-DID account on the destination with that token and a one-use invite.
   It starts deactivated.
3. Import the public CAR with `com.atproto.repo.importRepo`. Import each
   private STAR with `com.atproto.space.importRepo`. **Upload the saved blobs
   after the STAR import**, using `com.atproto.repo.uploadBlob`, and verify
   each returned CID equals the manifest. In the alpha lab, uploading them
   before the STAR import allowed garbage collection to remove them.
4. Ask the destination for `com.atproto.identity.getRecommendedDidCredentials`.
   With the user's independent recovery private key, sign a PLC operation that
   changes the PDS service endpoint and signing/KEM verification methods to
   the destination values. Keep the user's recovery public key in the new
   rotation-key list. Read back the PLC document and verify all three changes.
5. Activate the destination with `com.atproto.server.activateAccount`.
   Verify the profile, listing and each image/video from the destination as
   owner and as another admitted Space member. Only then deactivate the
   source with `com.atproto.server.deactivateAccount`.

This is a migration procedure, not an automatic backup. The live ODP PDS has
daily local backups, but an encrypted off-host restore has not been proven.
The [Spaces beta notice](https://atproto.com/blog/getting-ready-for-the-spaces-public-beta)
warns that alpha data may not migrate smoothly to the beta. A live beta
upgrade must repeat this proof with its actual software before promising
seamless transfer. Deletion from a source cannot erase another party's
screenshots, exports or retained backup.
