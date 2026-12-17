# Offline package journeys

The B1 through B6 package, credential, read, write and catalogue checks run the installed npm tarball, never a TypeScript loader.

The journey runner and package contract refuse to start outside a loopback-only network namespace.
[scripts/netns.ts](../scripts/netns.ts) runs directly in an existing loopback-only namespace, otherwise through `unshare` with user, PID, mount and network namespaces and `ip` from iproute2 when the host allows it.
If the `unshare` probe fails, as on Ubuntu 24.04 hosts that restrict unprivileged user namespaces, the helper creates a container with `docker create --network none --init --rm` and runs it with `docker start --attach`.
The Docker tier uses an x64 host and rootful daemon access, runs as the invoking UID and GID, and mounts the checkout, working directory and cache reported by `npm config get cache`.
On a cache miss, building the image from [scripts/netns.Dockerfile](../scripts/netns.Dockerfile) can require network access before the tests start.
The checks also need OpenSSL and a C compiler for process-interruption checks, which the Docker image provides.
If no tier is available, the helper prints `netns: skipped` with the reason and exits 0.
The maintainer's merge gate runs `npm run test:full` and an independent review.
`npm run test:full` wraps the test command with `TECHNITIUM_AXI_TEST_REQUIRE_NETNS=1`, which reports an unavailable tier and exits 2.
The isolated part is `npm run test:isolated`, which needs a loopback-only namespace.
Start journeys and their test files through npm: each journey puts links to the running Node and the npm named by `npm_execpath` ahead of the system folders, and stops with a message when npm did not start it.
`npm test` shares one namespace across its checks.
[scripts/run-journeys.ts](../scripts/run-journeys.ts) runs the selected journey tasks at most eight at a time, each as its own `scripts/journey.ts` process with its own fake servers, configuration and temporary root, and prints every report in task order.
The zone and apps-restore suites use the same pool through [scripts/journey-pool.ts](../scripts/journey-pool.ts).
The B6.01 closure journey replays its outcome journeys at most four at a time inside one process, each with its own fake vendors, home and temporary directory, and records their checks in task order.
`npm run check:generated` builds `dist` itself before comparing the generated files, so it does not depend on an earlier build.
A standalone `npm run check:journey` uses its own namespace when launched outside an existing loopback-only namespace.
The namespace enables only loopback and contains the CLI, server, adapter and subprocesses.
The B5.01 credential race uses a Unix socket in its own private `/tmp/axi-race-*` directory, because a socket path under a deep `TMPDIR` can exceed the 107-byte limit.
The directory is removed when the race ends, and the journey error names the reason if the race library cannot use its socket.
B1.02 verifies kernel egress denial by requiring a subprocess connection to `192.0.2.1:443` to fail with `ENETUNREACH`.
Follow the [README setup](../README.md#development) before running the offline checks.

The runner removes inherited credentials and installs the packed executable in an empty temporary prefix.
The cache at `node_modules/.cache/technitium-axi-pack` uses a digest of the Node version and each captured file's path, mode, byte length and contents.
The capture excludes the root `.git`, `node_modules` and `dist` entries and any name ending in `.tgz`.
The journey rejects symbolic links in the source tree outside the cache key exclusions.
On a cache miss, the journey builds and packs the same captured files in a private directory and records package pins from that build.
Journey builds regenerate `dist`, the command inventory and the read matrix only in that directory.
If the regenerated command inventory or read matrix differs from the captured copy, the journey fails before caching or installing the archive and asks the developer to run `npm run build`.
Missing cache metadata or a missing tarball triggers a rebuild.
The runner publishes from a staging directory and checks the existing entry on a rename collision.
If the first collision check finds an incomplete entry, the runner removes it and retries publication once.
A cached tarball whose SHA-256 no longer matches its recorded digest fails the journey.
After a build, the runner prunes other cached digests.
Each journey installs a private copy of the archive it read or built, so pruning cannot remove the tarball during installation.
The package contract still runs the publication `prepack` build and generated-contract check in the live tree on every run.
`npm run build` also regenerates build outputs in the live tree.
The journey sets `NODE_COMPILE_CACHE` for subprocesses in its test environment, including packaged CLI invocations.
The cache is removed with the journey's temporary root.
The interrupted configuration write checks disable that cache so the injected file boundaries match only product writes.
Discovery commands make zero vendor requests.
B1.02 and the credential journeys start two disposable HTTPS boundaries with synthetic identities.
Status and session fixtures follow the vendor top-level JSON response shapes.
The B5 user journeys run by `npm test` cover explicit login, bound session storage and removal, user mutations, protected issuance, admin sessions, accounts, groups and section permissions, and actual SSO caller authorization through a secondary-to-primary HTTPS proxy fixture.
It also runs `B5.sso-ldap` for partial SSO/LDAP settings updates, protected secrets, lost SSO restart responses and LDAP bind admission.
The five individual tasks `B5.OP-115`, `B5.OP-116`, `B5.OP-117`, `B5.OP-142` and `B5.OP-143` accept `--paths native --offline`.
Run the admin matrix alone with `npm run check:journey -- --task B5.admin-accounts --paths native --offline`; its individual plan IDs are defined in [admin-accounts-journey.ts](../scripts/admin-accounts-journey.ts).
Every B5 identity, user and admin account task also accepts its individual plan ID through `check:journey -- --task <id> --paths native --offline`.
The B5 protected-result journey repeats the restore secrets and custody-denial checks.
`npm test` also runs the `B5.03` task for the cluster routing and lifecycle matrix, including the protected configuration transfer read.
Run an individual lifecycle task with `npm run check:journey -- --task B5.OP-119 --paths native --offline`, replacing `119` with an ID from [cluster-journey.ts](../scripts/cluster-journey.ts).
These cluster journeys use synthetic HTTPS boundaries and accept only the native path; hosted write proof remains a separate release-candidate check.

```sh
npm test
npm exec -c 'node --test tests/journey.test.ts tests/vendor.test.ts tests/private-file.test.ts tests/gate-description.test.ts'
npm run typecheck
npm run check:generated
```

When run outside isolation, `tests/journey.test.ts` runs the argument and certificate checks on the host and reruns the file through the helper to verify that the cleanup and cancellation cases pass in isolation.
The host certificate check requires OpenSSL, and the rerun reports a named skip if no tier is available.

The hosted checks require a maintainer-supplied, reviewed but unmerged Artium admission fixture matching [the reviewed host contract](../tests/fixtures/host-contract.json).
Slices merge on this repository's gate, including the [package-contract check](../README.md#development) and native journeys, plus the separate deny check.
Hosted proof runs once per release or in one nightly batch using the reviewed frozen fixture with `--paths native,artium` (or `--paths artium` for hosted checks alone).
Stock Artium is unsupported until admission lands upstream.
Obtain the prepared Artium checkout, its revision and its exact reviewed JSON manifest from a maintainer.
The manifest supplies the revision as `fixtureCommit` and lists each tool tarball in `tools`, with a `tool` name, `tarball` path and hexadecimal `sha256` digest.
It must include `technitium-axi`; its tarball paths must resolve from the journey runner's working directory, so use absolute paths when preparing the fixture.
The manifest bytes must match the reviewed digest; rewriting paths requires a newly reviewed manifest and contract pin.
Prepare its dependencies and build before entering the offline namespace.
The original fixture worktree is read-only.
Use a disposable exported copy for these checks.
Its frozen pnpm lockfile contains relative artifact locations, so preserve their resolution when arranging the export and tarballs.
Any path selection that includes `artium` requires `unshare` or an existing loopback-only namespace.
The Docker tier supports native paths only and omits the Artium fixture environment variables.

```sh
export ARTIUM_FIXTURE_ROOT=/absolute/path/to/prepared/artium-fixture
export ARTIUM_FIXTURE_MANIFEST=/absolute/path/to/fixture/manifest.json
npm run check:journey -- --task B1.01 --paths native,artium --offline
npm run check:journey -- --task B1.02 --paths native,artium --offline
```

Pass the prepared checkout path through `ARTIUM_FIXTURE_ROOT` and the manifest path through `ARTIUM_FIXTURE_MANIFEST`; the revision is supplied through the manifest, not a separate flag.
Before starting the server, the harness verifies the manifest SHA-256, its `fixtureCommit` against the reviewed revision, and the pinned source-file SHA-256 digests.
It also checks that the fixture tarball's SHA-256 and the SHA-256 of the archive selected for installation both match the manifest's `technitium-axi` pin.
It refuses to continue on a mismatch; other tool tarballs are installed through the fixture's frozen pnpm lockfile with integrity checks.
Record the fixture revision with the release or nightly batch results, rather than copying the contract pin into this guide.
The host registry must contain that exact installed package, with pnpm integrity checks intact.
Missing fixture inputs for a selected Artium path, an omitted path selection and unknown paths fail explicitly.
Native-only runs do not require the Artium fixture; every selected path must execute successfully.
Each report separates expected, executed, failed, pending and skipped cases.

Hosted setup uses public login, password replacement, recent authentication, credential, tool, user and role endpoints.
The synthetic alpha caller has the tool grant; beta is authenticated without that grant.
The fixture stages a shared tool credential; status sends no bearer and authenticated reads consume only the isolated injected SecretRef.
Authenticated reads return a protected-result reference alongside their approved projection.
The protected result is retained in bounded host memory and is never written into ordinary output or audit.

The source-reviewed run, input-file, protected-result and existing transfer contracts live in [the reviewed host contract](../tests/fixtures/host-contract.json), including result binding, retrieval and retention limits.
The current host has no Technitium transfer route or transfer selection.
The harness checks that limit without inventing a route or claiming a completed transfer.
Later transfer slices require a host extension.

B2.01 through B2.04 cover the generated read matrix, protected formats, bounded paging/errors and archive-entry review.
B2.05 covers the 19 monitor reads: dashboard metrics and charts, cache navigation, DNS health checks, apps, settings and backup, DHCP leases and scopes, and logs.
Select one monitor operation with `--task B2.OP-015 --operation OP-015`, or run the group with `--task B2.05`.
They use the same task selector and paths as B1.
The B2 hosted path uses the same pinned fixture, which admits the complete read inventory and protected results beyond sessions.
It uses the authenticated result path returned by the host rather than inventing a Technitium transfer endpoint.
The response matrix is generated from typed contracts, retained public documentation example seeds and synthetic acceptance scenarios in [monitor-reads.json](../tests/fixtures/monitor-reads.json) and [admin-read-cases.json](../tests/fixtures/admin-read-cases.json); all POST fixtures are synthetic.
The archive review task performs no successful backup or transfer request.
The format task exercises independently defined ZIP entry worlds and exact protected bytes.
Hosted expiry checks advance the server process clock boundary without sleeping.

```sh
npm run check:journey -- --task B2.01 --paths native,artium --offline
npm run check:journey -- --task B2.02 --paths native,artium --offline
npm run check:journey -- --task B2.03 --paths native,artium --offline
npm run check:journey -- --task B2.04 --paths native,artium --offline
npm run check:journey -- --task B2.05 --paths native,artium --offline
```

`npm test` also runs `B2.admin-reads` on the native path for the admin, user, LDAP, zone, catalog, DNSSEC-view, record and allowed/blocked reads in the operation fixtures.
Use the same prepared Artium fixture described above to run this slice on both paths.
Select an individual operation with a matching `--task B2.OP-…` and `--operation OP-…` pair; supported IDs are the keys in the operation fixtures.

```sh
npm run check:journey -- --task B2.admin-reads --paths native,artium --offline
npm run check:journey -- --task B2.OP-141 --operation OP-141 --paths native,artium --offline
```

B3 checks cover write policy and journal (B3.01), record inputs and composite selectors (B3.02), concurrency and unknown outcomes (B3.03), upload materialization (B3.04), operation SecretRefs (B3.05), and credential conformance (B3.CR-013 and B3.CR-014).
They use loopback fake vendor HTTPS and synthetic credentials, and accept only `--paths native`.
Hosted write admission is separate release-candidate proof, not established by these journeys or the existing read admission fixture.
`npm test` includes those seven native B3 tasks, the DNSSEC write matrix (`B3.dnssec`), the list, cache, dashboard-history and DNS-client matrix (`B3.lists-cache`), and the zone lifecycle and record-write suite (`npm run test:zones`).
The DNSSEC matrix covers signing, unsigning, NSEC/NSEC3 conversion and parameters, DNSKEY TTL, private key creation and updates, publication, rollover, retirement, deletion and KSK activation.
Select an individual DNSSEC write with `--task B3.OP-035`, replacing `035` with the desired operation number, without a separate `--operation` flag.
Synthetic worlds check exact form inputs, protected PEM references, preview and replay boundaries, vendor prerequisite failures, selected-zone properties and records, and preservation of other zones.
NSEC3 conversion includes omitted values, explicit zeros, effective maxima of 50 iterations and 32 salt bytes, and rejection before dispatch above those bounds.
Lifecycle fixtures advance explicitly to show published, active and retired keys; see [Writes](../README.md#writes) for success semantics and subsequent inspection.
These fixtures prove CLI behavior against a fake vendor, not cryptographic correctness or live-server interoperability.

```sh
npm run check:journey -- --task B3.dnssec --paths native --offline
npm run check:journey -- --task B3.OP-040 --paths native --offline
```

`B3.lists-cache` covers dashboard history deletion, cache deletion and flush, allowed/blocked add, delete, flush and import, and DNS-client resolution with and without import.
Select an individual operation with `--task B3.OP-019`, replacing `019` with `054`, `055`, `057`, `058`, `059`, `060`, `063`, `064`, `065`, `066` or `077`; no separate `--operation` flag is needed.
The synthetic list and cache worlds check exact form inputs, preview and replay boundaries, import merging, vendor denial and preservation of unrelated storage.
The resolve worlds check grant separation, vendor permission and zone-type branches, AXFR and SOA cases, DNSSEC warning suppression, and zone, record and permission readbacks through a separate observer credential.
These checks prove behavior against synthetic HTTPS boundaries, not live-server interoperability.

```sh
npm run check:journey -- --task B3.lists-cache --paths native --offline
npm run check:journey -- --task B3.OP-077 --paths native --offline
```

B3.02 and B3.OP-052 add, update, delete and read back every record type, including [DNAME deletion](../README.md#writes), which must remove exactly the selected owner and type.
B2.02 generates a read-back case per record type for `zone record get`, `cache list` and the block and allow lists.
The record cases live in [record-inputs.json](../tests/fixtures/record-inputs.json).

Run the zone lifecycle and record-write suite alone with `npm run test:zones`.
Its operation selectors are listed in [zone-writes.test.ts](../tests/zone-writes.test.ts), using the lifecycle task list from [zone-journey.ts](../scripts/zone-journey.ts).
Select a task with `--task B3.OP-022`, for example, without a separate `--operation` flag.
The record-add, update and delete selectors each run the complete B3.02 record matrix.

```sh
npm run test:zones
npm run check:journey -- --task B3.OP-022 --paths native --offline
```

```sh
npm run check:journey -- --task B3.01 --paths native --offline
npm run check:journey -- --task B3.02 --paths native --offline
npm run check:journey -- --task B3.03 --paths native --offline
npm run check:journey -- --task B3.04 --paths native --offline
npm run check:journey -- --task B3.05 --paths native --offline
npm run check:journey -- --task B3.CR-013 --paths native --offline
npm run check:journey -- --task B3.CR-014 --paths native --offline
```

Node diagnostics report actual child PID, argv and executable hash without replacing the runner.

B4.OP-070, B4.OP-071, B4.OP-072, B4.OP-073, B4.OP-074, B4.OP-076 and B4.OP-085 cover app downloads, package uploads, uninstall, opaque config replacement and selected backup restore.
Run each with `npm run check:journey -- --task <id> --paths native --offline`, or run all seven with `npm run test:apps-restore`, also included in `npm test`.
The shared matrix checks exact form or multipart mapping, preserved unrelated state, protected response bytes and journal secrecy.
Handler failures report an unknown outcome and cannot replay the confirmed mutation.
Restore checks both delete-existing modes, a failure after an earlier category changed, and returned secrets with DNS settings excluded.

B4 settings checks use the field matrix in [configuration-matrix.json](../tests/fixtures/configuration-matrix.json) for form/JSON patches, structured fields, omitted-secret preservation and protected results.
The transfer checks cover file-only multipart, exact ZIP entry bytes, preview hash changes, size limits and custody denial before dispatch.
The settings and log action checks exercise success and vendor failure under the [write outcome policy](../README.md#writes), with replay denied.
Run each task with `npm run check:journey -- --task <id> --paths native --offline`, using `B4.01`, `B4.02`, `B4.03`, `B4.OP-080`, `B4.OP-082`, `B4.OP-083`, `B4.OP-136` or `B4.OP-137`.
Hosted proof remains a separate release-candidate check.

`B4.dhcp` runs the DHCP write matrix, or select `B4.OP-087`, `088`, `089`, `092`, `093`, `094`, `095`, `096` or `097` with the full `B4.OP-` prefix.
The native journeys verify lease selectors, conversions, reservation conflicts, scope creation and rename, configuration preservation, scope state and disk deletion through loopback HTTPS.
Scope replacement checks include stale baselines and reconciliation after a lost response.
The worlds are synthetic and do not establish live-server interoperability.

The harness verifies exact executable paths before normalizing their prefixes in emitted evidence.
Public request traces retain method, path, safe header metadata, input hash and synthetic caller identity.
They omit authorization values and request bodies.
Save reports outside the repository when retaining local evidence.
The HTTPS fixture loads a checked-in, test-only localhost key and certificate and writes a temporary CA certificate copy for clients.
Owned server processes, temporary CA certificate copies, database, sessions and temporary installations are removed after the run.

Credential tasks are B1.03, B1.04 and B1.CR-001, B1.CR-002, B1.CR-003, B1.CR-004, B1.CR-005, B1.CR-008, B1.CR-011 and B1.CR-012.
`npm test` runs `B1.03` and `B1.04`, which contain the checks of every individual `B1.CR` task.
Each uses the same selector form as the package tasks.

```sh
npm run check:journey -- --task B1.03 --paths native,artium --offline
npm run check:journey -- --task B1.04 --paths native,artium --offline
npm run check:journey -- --task B1.OP-001 --paths native,artium --offline --operation OP-001
npm run check:journey -- --task B1.OP-006 --paths native,artium --offline --operation OP-006
```

Linux atomic-write checks interrupt the actual packaged process at libc temporary-file creation, fsync and replacement boundaries and verify the prior config bytes survive.
Native Windows ACL and interruption checks are deferred and reported as PENDING in platform evidence; passing Linux journeys do not establish Windows conformance.

The B6 catalogue audit runs with `npm run check:journey -- --task B6.01 --paths native --offline` and is included in `npm test`.
It accepts only the native path; selecting `artium` is rejected.
Its independent [source inventory](../tests/fixtures/source-inventory.json) owns the reviewed vendor revision, operations, capabilities, API routes and accepted methods.
The audit reconciles those declarations, handler aliases and obsolete documentation spellings; browser authentication routes remain separate from CLI commands.
No browser is launched.
Every operation must appear in packaged discovery, expose matching public help, reconcile its source parameters and reach its canonical vendor route through an existing executable outcome journey.
Those journeys retain their exact wire, readback and failure assertions, including OP-040 conversion boundaries.
The report distinguishes parameter declaration reconciliation from certification of every semantic branch.
Source parameters handled at the credential or command boundary have explicit dispositions in [the audit implementation](../scripts/closure-journey.ts).
These dispositions are included in the report rather than silently dropping source parameters.

The audit verifies installed bytes against hashes captured from the package inputs before installation.
It proves refusal after tampering with the shipped inventory, credential schema, executable and package manifest, then restores and rechecks those bytes before executing the package.
The audit runs `npm run check:generated` against the checkout before looking up or building the archive.
Each outcome journey gets its own private home, credential state and loopback HTTPS vendors inside the network namespace.
The native report does not establish hosted admission, current stable source review, live commissioning or Windows conformance.
Hosted outcomes remain assigned to the separate release-candidate check.
The report lists no exclusions and sets `fullManagementComplete` true when every outcome journey passes.
