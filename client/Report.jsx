import {useState} from 'react';
import {ChevronLeft, ChevronRight, Shuffle} from 'lucide-react';
import {usePoll} from './poll.js';
import {copyText, period, periodSummary, projectNotes, timeline} from './derive.mjs';

export default function Report({state}) {
  const [scale, setScale] = useState('week');
  const [offset, setOffset] = useState(0);
  const [copied, setCopied] = useState(false);
  const p = period(scale, state.today, offset);
  const {data: log} = usePoll(`/api/log?from=${p.from}&to=${p.to}`);
  const {data: hours} = usePoll(`/api/hours?from=${p.from}&to=${p.to}`);
  if (!log || !hours) return null;
  const t = timeline(log, p, state.today, hours);
  const summary = periodSummary(log);
  const order = t.lanes.map(l => l.project);
  const rankOf = n => (order.indexOf(n.project) + 1) || order.length + 1;
  const notes = projectNotes(state.tasks, log, offset === 0, state.workProjects, state.active).sort((a, b) => rankOf(a) - rankOf(b));
  const cols = {gridTemplateColumns: `120px repeat(${t.days.length}, minmax(0, 1fr))`};
  const pick = s => { setScale(s); setOffset(0); };
  const copy = () => navigator.clipboard.writeText(copyText(p, summary, notes)).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); });

  return (
    <main className="report">
      <div className="report-head">
        <div>
          <h1>{p.label}</h1>
          <p className="soft">{summary}</p>
        </div>
        <div className="controls">
          <div className="segmented" role="group" aria-label="Time scale">
            <button type="button" aria-pressed={scale === 'week'} onClick={() => pick('week')}>Week</button>
            <button type="button" aria-pressed={scale === 'month'} onClick={() => pick('month')}>Month</button>
          </div>
          <div className="segmented">
            <button type="button" className="icon" aria-label="Previous period" onClick={() => setOffset(offset - 1)}><ChevronLeft size={18} /></button>
            <button type="button" className="icon" aria-label="Next period" disabled={offset === 0} onClick={() => setOffset(offset + 1)}><ChevronRight size={18} /></button>
          </div>
        </div>
      </div>

      <section className="timeline" aria-label="Timeline">
        <div className="tl-inner">
          <div className="tl-row tl-heads" style={cols}>
            <span />
            {t.days.map(d => <span key={d.day} className={d.today ? 'is-today' : undefined}>{d.label}</span>)}
          </div>
          <div className="tl-row tl-switches" style={cols}>
            <span>Switches</span>
            {t.switches.map((s, i) => <span key={t.days[i].day}>{s && <Shuffle size={14} role="img" aria-label={s}><title>{s}</title></Shuffle>}</span>)}
          </div>
          {t.lanes.length === 0 && <p className="faint empty">Nothing logged in this period.</p>}
          {t.lanes.map(lane => (
            <div className="tl-row" style={cols} key={lane.project}>
              <span className="lane-name" title={lane.project}>{lane.project}</span>
              {lane.cells.map((c, i) => (
                <span key={t.days[i].day} className={`cell${c.level ? ` l${c.level}` : ''}${c.future && !c.worked ? ' future' : ''}`} title={c.title || undefined}>
                  {c.label && <span className="hours">{c.label}</span>}
                  {c.done.length > 0 && <span className="dot" />}
                </span>
              ))}
            </div>
          ))}
          <div className="legend">
            <span>Less<span className="ramp" aria-hidden="true"><span className="key l1" /><span className="key l2" /><span className="key l3" /><span className="key l4" /></span>More hours: estimated from your commits and Claude turns</span>
            <span><span className="dot" />Something finished</span>
            <span><Shuffle size={14} className="warn" aria-hidden="true" />Moved onto other work</span>
          </div>
        </div>
      </section>

      <div className="summary-head">
        <h2>Summary</h2>
        <button type="button" className="primary-button" onClick={copy}>{copied ? 'Copied' : 'Copy for boss'}</button>
      </div>
      <section className="notes" aria-label="By project">
        {notes.map(n => (
          <article key={n.project}>
            <div className="note-head"><h3>{n.project}</h3>{n.status && <span className={`tone-${n.status.tone}`}>{n.status.text}</span>}</div>
            <p className="soft">
              {n.done.length ? `Finished: ${n.done.join('; ')}.` : 'Nothing finished.'}
              {n.open.length > 0 && ` Open: ${n.open.join('; ')}.`}
            </p>
          </article>
        ))}
      </section>
    </main>
  );
}
