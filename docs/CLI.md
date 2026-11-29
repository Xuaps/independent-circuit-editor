# CLI usage

Build the project before running the CLI:

```sh
npm run build
```

The direct executable is `dist/cli/index.js`. Use `--help` for the current command list:

```sh
node dist/cli/index.js --help
```

Example verification:

```sh
node dist/cli/index.js verify examples/p0/selfhold.circuit.json \
  --scenario examples/p0/start-stop.scenario.json
```

The CLI reads and writes the project's own JSON format. It does not support proprietary `.CAD` files. Machine-readable commands emit JSON responses and use process exit codes to distinguish success, validation failures, and operational errors.

The CLI and browser use the same contracts and deterministic simulation core, but a successful CLI result is not an electrical-safety certification.

## Catalog and protocol versions

`new`, `library list`, and `library describe` default to `core.dc:1` and emit `apiVersion: 1`. Opt into the expanded catalog with `--model-set core.dc:2`:

```sh
node dist/cli/index.js new --model-set core.dc:2 --output lesson.circuit.json
node dist/cli/index.js library describe core.switch.spst --model-set core.dc:2
```

Opt into the A/B selector catalog separately with `--model-set core.dc:3`.

```sh
node dist/cli/index.js new --model-set core.dc:3 --output selector.circuit.json
node dist/cli/index.js library describe core.selector.ab.controller --model-set core.dc:3
node dist/cli/index.js library describe core.selector.ab.contact --model-set core.dc:3
```

Opt into the fixed on-delay catalog with `--model-set core.dc:4`. New browser designs use v4; opening or saving an existing v1–v3 design keeps its original profile. No file conversion is offered.

```sh
node dist/cli/index.js new --model-set core.dc:4 --output timer.circuit.json
node dist/cli/index.js library describe core.timer.ton.coil --model-set core.dc:4
node dist/cli/index.js library describe core.timer.ton.contact.no --model-set core.dc:4
```

File commands select the protocol from the project's exact `formatVersion` and `modelSet`. A v2, v3 or v4 project requires operations and scenarios of that same version. The operation target contains `projectId`, `expectedRevision`, and the exact `modelSet` (for example, `{ "id": "core.dc", "version": 4 }`). A scenario target contains `projectId`, `revision`, and the exact `modelSet`. Unknown or mixed inputs are rejected, not converted or interpreted as another version. Once a version is selected, the command uses that `apiVersion` on success or failure. Before a supported version is selected, command errors still use the default v1 envelope.

The ideal maintained switch accepts explicit `setOn` and `setOff` actions and exposes committed `closed` on the instance. Each fresh run starts with the switch open; its live position is not saved.

The selector controller accepts `selectA` and `selectB`; the linked contact accepts no actions. Each instance exposes committed Boolean `closed`, and the shared `selectorAB` device exposes Boolean `selectedB`. Each fresh run starts in A (`selectedB: false`), closing the linked A contact and opening the controller's B contact. Selecting B reverses those closures. Linking shares position, not wiring: each lamp requires its own explicitly wired switched path and return. Live position is never saved. This is not a physical three-terminal selector model.

The fixed on-delay coil exposes Boolean instance `powered`; its explicitly bound timed NO contact exposes Boolean instance `closed`, following device `onDelayTimer` Boolean `done`. Neither timer symbol accepts external actions. A fresh run starts with the delay incomplete. Power the coil with an explicitly wired path, for example through the maintained switch. After 1,000 uninterrupted virtual ms, the contact closes even without a scenario input at that time. Inputs scheduled at expiry settle first; loss of coil power cancels the delay or opens a completed contact immediately. Re-enabling needs the full interval. Link the contact to the timer and wire its load path and return separately. There is no saved live timer state, adjustment, or hardware timing claim.
