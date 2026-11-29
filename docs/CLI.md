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

File commands select the protocol from the project's exact `formatVersion` and `modelSet`. A v2 project uses v2 operations and scenarios; a v2 operation target includes `projectId`, `expectedRevision`, and `modelSet: { "id": "core.dc", "version": 2 }`. Unknown or mixed inputs are rejected, not converted or interpreted as another version. Once v2 is selected, the command emits `apiVersion: 2` on success or failure. Before a supported version is selected, command errors still use the default v1 envelope.

The ideal maintained switch accepts explicit `setOn` and `setOff` actions and exposes committed `closed` on the instance. Each fresh run starts with the switch open; its live position is not saved.
