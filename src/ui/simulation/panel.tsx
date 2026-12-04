import { isTimedContact, maintainedSwitchId, selectorControllerId, timedNcContactId, timerCoilId } from '../../core/catalog';
import { channel, knownBoolean } from './presentation';
import type { Actuation } from './actuation';
import type { EditorClient, EditorView } from '../editor/application';
import type { EditorLanguage } from '../locale/preference';
import { simulationCopy } from './copy';
export function SimulationControls({ client, view, busy, actuation, language }: { client: EditorClient; view: EditorView; busy: boolean; actuation: Actuation; language: EditorLanguage }) {
  const active = view.mode !== 'Editing', copy = simulationCopy[language];
  return <div className="mode-controls"><span className={`mode-chip ${active ? 'live' : ''}`}>{view.mode === 'Editing' ? copy.editChip : copy.modes[view.mode].toUpperCase()}</span>
    <nav aria-label={copy.controls}><button className="primary" hidden={active} disabled={active || busy} onClick={() => void client.run().catch(() => undefined)}>{copy.run}</button>
      <button hidden={!active} disabled={view.mode !== 'Running'} onClick={() => client.control({ kind: 'pause' })}>{copy.pause}</button>
      <button hidden={view.mode !== 'Paused'} disabled={view.mode !== 'Paused'} onClick={() => client.control({ kind: 'resume' })}>{copy.resume}</button>
      <button hidden={view.mode !== 'Paused'} disabled={view.mode !== 'Paused'} onClick={() => client.control({ kind: 'step' })}>{copy.step}</button>
      <button hidden={!active} disabled={!active} onClick={() => { actuation.release(); client.stop(); }}>{copy.stop}</button>
      <details name="command-menu" className="runtime-menu" onClick={event => { if ((event.target as HTMLElement).closest('button')) event.currentTarget.open = false; }}><summary>{copy.runtime}</summary><button onClick={() => { actuation.release(); client.stop(true); }}>{copy.reset}</button></details></nav>
  </div>;
}
type UnassignedSymbol = Readonly<{ id: string; label: string }>;
export function SimulationPanel({ client, view, select, actuation, language, missingDcSource, unassignedRelayContacts, unassignedSelectorContacts, unassignedTimers, timerOwnerIssues }: {
  client: EditorClient; view: EditorView; select(ids: string[]): void; actuation: Actuation; language: EditorLanguage;
  missingDcSource: boolean;
  unassignedRelayContacts: readonly UnassignedSymbol[];
  unassignedSelectorContacts: readonly UnassignedSymbol[];
  unassignedTimers: readonly UnassignedSymbol[];
  timerOwnerIssues: readonly Readonly<{ name: string; missing: boolean }>[];
}) {
  const active = view.mode !== 'Editing', runtime = view.runtime, copy = simulationCopy[language];
  const error = client.runtimeError();
  const needsBinding = unassignedRelayContacts.length > 0 || unassignedSelectorContacts.length > 0 || unassignedTimers.length > 0 || timerOwnerIssues.length > 0;
  const instances = view.design.sheets.flatMap(s => s.instances);
  const switches = instances.filter(i => i.definition.id === maintainedSwitchId);
  const selectors = instances.filter(i => i.definition.id === selectorControllerId);
  const timers = instances.filter(i => i.definition.id === timerCoilId || isTimedContact(i.definition.id));
  const canSet = view.mode === 'Running' || view.mode === 'Paused';
  const pendingBySwitch = new Map<string, { count: number; last: 'ON' | 'OFF' }>();
  const pendingBySelector = new Map<string, { count: number; last: 'A' | 'B' }>();
  if (view.mode === 'Paused' && runtime) {
    for (const { actions } of runtime.pending) for (const { instanceId, action } of actions) {
      if (action === 'setOn' || action === 'setOff') {
        pendingBySwitch.set(instanceId, { count: (pendingBySwitch.get(instanceId)?.count ?? 0) + 1, last: action === 'setOn' ? 'ON' : 'OFF' });
      } else if (action === 'selectA' || action === 'selectB') {
        pendingBySelector.set(instanceId, { count: (pendingBySelector.get(instanceId)?.count ?? 0) + 1, last: action === 'selectB' ? 'B' : 'A' });
      }
    }
  }
  return <section className="simulation" aria-label={copy.simulation} hidden={!active && !runtime}>
    <h2>{copy.simulation} — {copy.modes[view.mode]}</h2>
    <p data-testid="runtime-clock">{copy.virtualTime}: {runtime?.timeMs ?? 0} ms</p>
    {error && <p role="alert">{copy.fault && `${copy.fault} `}<span lang="en">{error}</span></p>}
    {(missingDcSource || needsBinding) && <section aria-label={copy.readiness}>
      <h3>{copy.readiness}</h3>
      {missingDcSource && <p>{copy.sourceMissing}</p>}
      {needsBinding && copy.bindingHint && <p>{copy.bindingHint}</p>}
      {unassignedRelayContacts.length > 0 && <div lang="en">
        <p>Select a contact below, then use <strong>Stop simulation</strong> to unlock editing. In the Selection inspector, choose the intended relay coil’s device under <strong>Bound device</strong>, then select <strong>Apply binding</strong>.</p>
        <ul>{unassignedRelayContacts.map(({ id, label }) => <li key={id}>
          <button onClick={() => select([id])}>Select {label}</button>
          <p>This contact is not bound to a relay device.</p>
        </li>)}</ul>
      </div>}
      {unassignedSelectorContacts.length > 0 && <div lang="en">
        <p>Use <strong>Stop simulation</strong> to unlock editing, then select the unassigned contact. In the Selection inspector, choose the intended selector under <strong>Bound device</strong>, then choose <strong>Apply binding</strong>.</p>
        <ul>{unassignedSelectorContacts.map(({ id, label }) => <li key={id}><button onClick={() => select([id])}>Select {label}</button></li>)}</ul>
      </div>}
      {unassignedTimers.length > 0 && <div lang="en">
        <p>Use <strong>Stop simulation</strong> to unlock editing, then select the unassigned timer symbol. Choose the intended timer under <strong>Bound device</strong>, then <strong>Apply binding</strong>.</p>
        <ul>{unassignedTimers.map(({ id, label }) => <li key={id}><button onClick={() => select([id])}>Select {label}</button></li>)}</ul>
      </div>}
      {timerOwnerIssues.length > 0 && <div lang="en">
        <p>Use <strong>Stop simulation</strong> to unlock editing. Each linked timer needs exactly one on-delay coil bound to it.</p>
        <ul>{timerOwnerIssues.map(({ name, missing }) => <li key={name}>{name}: {missing ? 'Bind one on-delay coil or link the contact to a timer with a coil.' : 'Remove or rebind the extra coils.'}</li>)}</ul>
      </div>}
    </section>}

    {active && <div aria-label={copy.momentary}>{instances.filter(i => i.definition.id.startsWith('core.pushbutton.')).map(i => {
      const name = view.design.devices.find(d => d.id === i.deviceId)?.name ?? i.id;
      return <button key={i.id} data-actuator={i.id} disabled={view.mode === 'Faulted'} {...actuation.bind<HTMLButtonElement>(i.id, 'panel')}>{copy.hold(name, i.definition.id.endsWith('.nc'))}</button>;
    })}</div>}
    {active && switches.length > 0 && <section className="maintained-controls" lang="en" aria-label="Maintained switch controls">
      <h3>Maintained switch controls</h3>
      {switches.map(i => {
        const name = view.design.devices.find(d => d.id === i.deviceId)?.name ?? i.id;
        const closed = runtime && knownBoolean(channel(runtime, 'instance', i.id, 'closed'));
        const pending = pendingBySwitch.get(i.id);
        const statusId = `maintained-state-${i.id}`, pendingId = `maintained-pending-${i.id}`;
        const descriptionIds = `${statusId} ${pendingId}`;
        return <div key={i.id}>
          <p id={statusId} role="status">{name} · Committed: {closed === true ? 'ON (closed)' : closed === false ? 'OFF (open)' : 'unavailable'}</p>
          <button disabled={!canSet} aria-describedby={descriptionIds} onClick={() => client.control({ kind: 'input', instanceId: i.id, action: 'setOn' })}>Set {name} ON</button>
          <button disabled={!canSet} aria-describedby={descriptionIds} onClick={() => client.control({ kind: 'input', instanceId: i.id, action: 'setOff' })}>Set {name} OFF</button>
          <div id={pendingId} role="status">{pending && <p>Pending: {pending.count === 1 ? pending.last : `${pending.count} commands (last: ${pending.last})`} · Step or Resume to apply</p>}</div>
        </div>;
      })}
    </section>}
    {active && selectors.length > 0 && <section className="selector-controls" lang="en" aria-label="A/B selector controls">
      <h3>A/B selector controls</h3>
      {selectors.map(i => {
        const name = view.design.devices.find(d => d.id === i.deviceId)?.name ?? i.id;
        const selectedB = runtime && knownBoolean(channel(runtime, 'device', i.deviceId, 'selectedB'));
        const pending = pendingBySelector.get(i.id);
        const nameId = `selector-name-${i.id}`, positionId = `selector-position-${i.id}`, pendingId = `selector-pending-${i.id}`;
        const describedBy = `${positionId} ${pendingId}`;
        return <div key={i.id} role="group" aria-labelledby={nameId}>
          <h4 id={nameId}>{name}</h4>
          <p id={positionId} role="status">Committed position: {selectedB === true ? 'B' : selectedB === false ? 'A' : 'unavailable'}</p>
          <button disabled={!canSet} aria-label={`Select A for ${name}`} aria-describedby={describedBy} onClick={() => client.control({ kind: 'input', instanceId: i.id, action: 'selectA' })}>Select A</button>
          <button disabled={!canSet} aria-label={`Select B for ${name}`} aria-describedby={describedBy} onClick={() => client.control({ kind: 'input', instanceId: i.id, action: 'selectB' })}>Select B</button>
          <div id={pendingId} role="status">{pending && <p>Pending: {pending.count === 1 ? pending.last : `${pending.count} commands (last: ${pending.last})`} · Step or Resume to apply</p>}</div>
        </div>;
      })}
    </section>}
    {(active || runtime) && timers.length > 0 && <section lang="en" aria-label="Fixed on-delay timer status">
      <h3>Fixed on-delay timers</h3>
      <p>Delay completes after 1,000 uninterrupted virtual ms of coil power. Pause freezes virtual time; Step advances it and applies due changes.</p>
      {timers.map(i => {
        const coil = i.definition.id === timerCoilId;
        const contactName = i.definition.id === timedNcContactId ? 'Timed NC' : 'Timed NO';
        const name = view.design.devices.find(d => d.id === i.deviceId)?.name ?? 'Unassigned';
        const value = runtime && knownBoolean(channel(runtime, 'instance', i.id, coil ? 'powered' : 'closed'));
        const done = runtime && knownBoolean(channel(runtime, 'device', i.deviceId, 'done'));
        const nameId = `timer-symbol-${i.id}`;
        return <div key={i.id} role="group" aria-labelledby={nameId}>
          <h4 id={nameId}>{name} · {coil ? 'On-delay coil' : contactName}{i.label && ` · ${i.label}`}</h4>
          {coil ? <>
            <p role="status">Coil: {value === true ? 'Powered' : value === false ? 'Not powered' : 'Unavailable'}</p>
            <p role="status">Delay complete: {done === true ? 'Yes' : done === false ? 'No' : 'Unavailable'}</p>
          </> : <p role="status">{contactName} contact: {value === true ? 'Closed' : value === false ? 'Open' : 'Unavailable'}</p>}
        </div>;
      })}
    </section>}
    {runtime && <>
      <details className="runtime-details"><summary>{copy.technical}</summary>
      <div lang="en"><p>Outcome: {runtime.status}; {runtime.complete ? 'core committed outcome' : 'incomplete / last acknowledged history'}. Potential cues: positive (+), return (−), floating (?). NOT current.</p>
      <p data-testid="pending-intents">Pending intent ({runtime.pending.length}): {runtime.pending.flatMap(t => t.actions.map(a => `${a.instanceId}: ${a.action}`)).join('; ') || 'none'}. Pending is not committed.</p>
      <p>Glyph legend: ? unknown/unavailable · U unsupported · ! faulted (hover badge for reason). Dashed blade is unavailable, not confirmed open. Filled coil + bars means powered; lamp rays mean lit. Pending input is not mechanical acknowledgment.</p>
      <h3>Committed observables</h3><ul>{runtime.live.map(o => <li key={`${o.target.kind}:${o.target.id}:${o.observable}`} data-observable={`${o.target.id}/${o.observable}`}><button onClick={() => select([o.target.id])}>{view.design.devices.find(d => d.id === o.target.id)?.name ?? view.design.sheets[0]!.instances.find(i => i.id === o.target.id)?.label ?? o.target.id} {o.target.id} · {o.observable}: {o.value.quality === 'known' ? String(o.value.value) : `${o.value.quality} (${o.value.code})`}</button></li>)}</ul>
      <h3>Electrical inspection</h3><ul>{runtime.electrical?.nets.map(n => <li key={n.id}><button onClick={() => select([...n.wireIds])}>{n.potential} · terminals {n.nodeIds.join(', ')} · wires {n.wireIds.join(', ')}</button></li>)}</ul>

      <details><summary>Historical trace — last {runtime.history.length} frames (tail only; stops retain last acknowledged data)</summary><pre data-testid="runtime-trace">{JSON.stringify(runtime.history)}</pre></details>
      </div></details>
      {runtime.diagnostics.map((d, n) => <p role="alert" key={n}><button onClick={() => select([...d.objectIds])}><span lang="en">{d.code}: {d.message}</span> — {copy.diagnosticAction}</button></p>)}
    </>}
  </section>;
}
