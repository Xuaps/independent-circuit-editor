# Independent Circuit Editor

An independently developed, browser-based editor and deterministic simulator for a small educational 24 V DC circuit model. It includes a Node.js CLI that uses the same project contracts and simulation core.

This project is not CADe_SIMU, is not a compatible replacement, and does not import `.CAD` files. It is an educational tool, not a substitute for qualified electrical engineering or safety review.

## Try a bundled lesson in your browser

To follow the English menu labels and typed prompt choices below, select **English** in the project header’s **Editor language** menu (labeled **Idioma del editor** in Spanish). **Español** is available for supported editor controls; lesson text may remain in English, and native file dialogs may use your browser or system language. If a replacement prompt is unclear, cancel rather than discard your work.

Open the [public preview](https://circuits.xuaps.com/). If a simulation is running, choose **Stop simulation** first. Loading a lesson replaces the drawing in this tab. To keep your work, finish **Save** or use **Download copy**, then check that the saved or downloaded file reopens. Only applied edits are included. **Export design SVG** and **Design print preview** are for static handouts, not circuit project JSON you can reopen and edit.

**Parts to place** follows the open project’s profile, shown near the title. Use each lesson in its own profile. To start fresh instead, choose **New**: it replaces the drawing in this tab with a separate blank **Expanded v5** project, not an upgrade of the lesson. Finish **Save** or verify a reopened copy first if you need to keep your work. If prompted and unsure, choose **Cancel**.

When ready, open **More files** and pick a lesson. If prompted, type **Discard** only if you have nothing to keep or have verified your copy; otherwise choose **Cancel**. Once the lesson opens, select **Run**.

| Lesson | What to look for |
| --- | --- |
| **Load example** | Hold and release the circuit's Start button. The relay and lamp stay on until you press the circuit's Stop button. The simulation keeps running; choose **Stop simulation** to return to editing. |
| **Load pushbutton comparison** | Hold and release each button. The normally open branch lights while held; the normally closed branch goes dark while held. |
| **Load relay interlock lesson** | Turn RequestA on, then RequestB. B's lamp stays dark while A is active; turn A off to see B take over. |
| **Load timed changeover lesson** | Turn TimerEnable on. After 1,000 ms of uninterrupted virtual time, the normally closed branch's lamp goes dark and the normally open branch's lamp lights. See [Timed changeover steps](#timed-changeover-steps). |

### Timed changeover steps

1. Follow the language and safe-open guidance above, then choose **More files → Load timed changeover lesson** and **Run**. Open **Live values and electrical details**. Under **Committed observables**, check `lit`: at rest, `LampNC` is `true` and `LampNO` is `false`.
2. **Pause** and note **Virtual time**. Choose **Set TimerEnable ON**, then **Step +1 ms** to commit it. Choose **Set TimerEnable OFF** and **Step +1 ms** again. While paused, a pending choice has not changed the committed state. **Resume** until at least 1,000 virtual ms have passed since the noted time. The lamps should still show their rest values; the interrupted ON did not cause a delayed swap.
3. **Pause** and note the new **Virtual time**. Choose **Set TimerEnable ON**, then **Step +1 ms** and **Resume**. Keep it ON; when virtual time reaches 1,000 ms past the new noted time, `LampNC` is `false` and `LampNO` is `true`. Use the simulation clock, not a wall clock.
4. While running, choose **Set TimerEnable OFF** and check that the committed `lit` values return to rest (`LampNC` `true`, `LampNO` `false`). Choose **Stop simulation**.

### Open the A/B selector lesson from a file

1. Open the [A/B selector two-lamp project file (`.circuit.json`)](examples/selector/ab-selector.circuit.json) and use **Download raw file**. This disposable v3 lesson isn't listed in **More files**.
2. In the editor, stop any running simulation. Finish **Save**, or use **Download copy** and verify that the copy reopens, before replacing work you want to keep. Choose **Open** in **Files** and select the downloaded lesson. At the replacement prompt, choose **Cancel** to keep the current drawing, or enter **Discard** only when ready to replace it.
3. In **Build → Object list**, select **Unassigned · Linked selector contact (2 terminals)**. In the Selection inspector, choose **LessonSelector · selectorAB** under **Bound device**, then **Apply binding**. This shares the selector's position; the two lamp branches are already wired.
4. Choose **Run** and find **LessonSelector** under **A/B selector controls**. Predict which lamp will light before each change. At **Committed position: A**, only **LampA** lights. Choose **Select B** and wait for committed B: only **LampB** lights. Choose **Select A** to return to LampA only. Use **Stop simulation** when done.

If **Run** reports `MISSING_CONTROLLER` for a known A/B selector device in **Inspector and wiring → Diagnostics / preflight**, note the reported device ID. If editing is locked, choose **Stop simulation**. Select a placed **A/B selector (controller)** and compare its **Device ID** under **Selection inspector → Technical identity** with the reported ID. Use the actual ID, not the device name or the current **Bound device** choice. If you’re unsure which device is involved, leave the design unchanged. Running again rechecks readiness; it does not repair the design.

These lessons use an ideal 24 V DC model. They do not demonstrate physical switching, hardware timing, or safety.

While a lesson is running, a `lit: false` value under **Live values and electrical details → Committed observables** means the model reports that lamp off, not why. Terminal cues show potential, not current.

### If Run shows `SOURCE_COUNT`

The ideal DC model requires exactly one placed, bound DC source. Two placed, bound sources block **Run** even when neither is wired. Having no placed, bound source also triggers `SOURCE_COUNT`; a placed but unbound source does not count. In **Inspector and wiring**, expand **Diagnostics / preflight** to see the rule and any other diagnostics. If editing is locked after **Run**, choose **Stop simulation** to return to editing.

### If Run lists an unbound relay contact

If **Run** shows `UNBOUND_INSTANCE` and lists a relay contact under **Simulation → Design readiness**, use that contact’s **Select …** button. If editing is locked, choose **Stop simulation** to unlock it. Under **Bound device** in the Selection inspector, choose the existing relay device that the intended placed relay coil uses, then choose **Apply binding**. If you’re unsure which device to choose, leave the binding unchanged. Binding shares relay state; it does not connect wires. **Run** again to recheck readiness; other issues may still block simulation.

## Change a wire route or add a junction

Stop the simulation before editing. The steps use the English editor labels.

- **Change the route without changing connections.** Select one straight wire with no waypoints. In **Inspector and wiring → Explicit wiring**, choose **Edit route** if offered. Move the preview, then choose **Apply route** to keep it or **Cancel** to leave the wire unchanged. Use **Remove detour** when offered to straighten the wire. Both ends stay in place, and crossings do not become connections.
- **Add a junction without adding a branch.** With **Select / Cancel (Escape)** active, use a desktop mouse to double-click with the primary button on a clear interior point of one wire segment. Avoid ends, bends, existing nodes, and crossings. Or select the wire and, in **Explicit wiring**, enter an interior point on that wire in **Split X** and **Split Y**. Keep **Split only** selected and choose **Split / join explicitly**. The split creates one junction and keeps the original ends connected through it; it does not join any crossing wire.

One **Undo** reverses each applied change.

### Try it: a crossing is not a connection

1. Open the [crossing practice project file (`.circuit.json`)](examples/wiring/crossing-practice.circuit.json) and use **Download raw file**. Stop any running simulation. Finish **Save**, or use **Download copy** and verify that the copy reopens, before replacing work you want to keep. Choose **Files → Open** and select the disposable practice file. If prompted, choose **Cancel** to keep your work or type **Discard** only when ready to replace it.
2. Predict which lamp will light. Choose **Run** and expand **Live values and electrical details**. Under **Committed observables**, check the `lit` values for **Reference** and **Practice**. Reference is `true`; Practice is `false` even though its feed crosses a powered wire. Choose **Stop simulation**.
3. Select the horizontal wire just right of **Practice**, between the lamp and the crossing. In **Inspector and wiring → Explicit wiring**, check **Wire 1** reads `From practice_symbol/p2 → To dangling:460,290`. Set **Wire end** to **to** and **Join endpoint** to **Junction 2 (560,290)** at **Join target**, then choose **Join selected wire end**. You are moving one end to the existing junction, not joining at the crossing.
4. **Run** again and reopen the live details: now both `lit` values are `true`. **Stop simulation**, choose **Undo (1)**, then **Run** and check the live details once more. Reference is still `true`; Practice is back to `false`. Stop when done. The crossing never gained a junction; the connection was made at the labeled target. This is an ideal DC model exercise, not physical wiring guidance.

## Current scope

- One-sheet circuit projects in the project's own JSON format
- The v1 catalog includes DC supplies, push buttons, relay coils and contacts, and lamps. Expanded profiles add parts such as a maintained SPST switch, A/B selector controller and contact, and a fixed on-delay coil with timed NO and NC contacts, depending on the profile. See [Catalog and protocol versions](docs/CLI.md#catalog-and-protocol-versions) for availability.
- Relay, A/B selector, and timed contacts can bind explicitly to a compatible device to share its state. Binding does not connect wires.
- Deterministic Run, Pause, Step, Resume, Stop, and Reset behavior. **Runtime → Reset runtime** clears the retained simulation trace and resets virtual time without changing the drawing.
- Browser save/open/download, best-effort local recovery (not a backup), SVG export, and print
- Offline reload of the production editor at the same origin: load it successfully online first and wait for **Offline ready** in Files.
- If Files shows **Editor update ready**, that does not mean your drawing is saved. Before closing any editor tab or window, check all of them for work you want to keep. For each drawing you want to keep, finish **Save** if offered, or use **Download copy** and reopen the copy to verify it. These files contain applied drawing edits, not unapplied inputs. If you cannot confirm that you have the work you want to keep, keep working instead of closing or reloading. Then follow **How to update safely** when available: close all tabs and windows for this editor, then reopen it online in your normal browser window.
- Shared-core CLI validation, editing, inspection, and scenario verification

See [documented limitations](docs/LIMITATIONS.md) before relying on the application.

## Requirements

- Node.js 22
- npm 10 or 11

## Local development

```sh
npm ci
npm run dev
```

Open the loopback URL printed by Vite.

## Production build

```sh
npm ci
npm run typecheck
npm run build
npm run manifest
npm run preview
```

The deployable static site is `dist/ui/`. The CLI bundle is `dist/cli/index.js`. The build regenerates `public/THIRD_PARTY_NOTICES.txt` from the locked production npm dependency graph and includes it in the static site; this attribution file is not legal certification.

## Validation

```sh
npm run typecheck
npm run check:boundaries
npm run test:unit
npm run test:contracts
npm run build
npm run test:integration:built
npm run test:browser
npm run manifest
```

The browser gate uses Chromium and includes the production offline path. Passing automated checks does not establish electrical, accessibility, browser, deployment, or safety certification.

## CLI

After building:

```sh
node dist/cli/index.js verify examples/p0/selfhold.circuit.json \
  --scenario examples/p0/start-stop.scenario.json
```

See [CLI usage](docs/CLI.md).

## Delivery

GitHub Actions validates pull requests without publication permissions. A green push to `main` builds once, validates the exact build, records its SHA-256 manifest, and may deploy only `dist/ui/` to the repository's root GitHub Pages site. Manual workflow dispatch can select a previous known-good Git revision for a fully revalidated rollback.

Pages activation, the first push, and the first deployment remain owner-controlled operations.

See [operations and rollback](docs/OPERATIONS.md) and the [origin migration guide](docs/ORIGIN-MIGRATION.md), including browser-state and offline-readiness limitations between origins.

## License

First-party content in this public snapshot is licensed under the [MIT License](LICENSE).
