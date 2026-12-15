import {useState} from 'react';
import {ChevronLeft, ChevronRight, Shuffle} from 'lucide-react';
import {usePoll} from './poll.js';
import {copyText, hoursGauges, noteMeta, period, periodSummary, projectNotes, timeline} from './derive.mjs';

const SHOWN_DAYS = 3;

function Note({n}) {
  const [all, setAll] = useState(false);
  const groups = all ? n.groups : n.groups.slice(0, SHOWN_DAYS);
  const hidden = n.groups.slice(SHOWN_DAYS).reduce((s, g) => s + g.items.length, 0);
  return (
    <article>
      <div className="note-head"><h3>{n.project}</h3>{n.status && <span className={`pill tone-${n.status.tone}`}>{n.status.text}</span>}</div>
      <p className="note-meta">{noteMeta(n)}</p>
      {n.open.length > 0 && <p className="note-next"><span className="faint">Working on </span>{n.open.join('; ')}</p>}
      {groups.length > 0 && (
        <dl className="done-days">
          {groups.map(g => (
            <div key={g.day}>
              <dt>{g.label}</dt>
              <dd><ul>{g.items.map((t, i) => <li key={i}>{t}</li>)}</ul></dd>
            </div>
          ))}
        </dl>
      )}
      {hidden > 0 && <button type="button" className="link-button" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show less' : `Show ${hidden} more`}</button>}
    </article>
  );
}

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
  const gauges = hoursGauges(p, state.today, hours);
  const order = t.lanes.map(l => l.project);
  const rankOf = n => (order.indexOf(n.project) + 1) || order.length + 1;
  const notes = projectNotes(state.tasks, log, offset === 0, state.workProjects, state.active, hours).sort((a, b) => rankOf(a) - rankOf(b));
  const quiet = notes.filter(n => n.quiet).map(n => n.project);
  const cols = {gridTemplateColumns: `130px repeat(${t.days.length}, minmax(0, 1fr))`};
  const pick = s => { setScale(s); setOffset(0); };
  const copy = () => navigator.clipboard.writeText(copyText(p, summary, notes, state.today, gauges, hours)).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); });

  return (
    <main className="report">
      <div className="report-head">
        <div className="report-title">
          <h1>{p.label}</h1>
          <p className="soft">{summary}</p>
        </div>
        <div className="head-right">
        {gauges.workDays > 0 && (
          <div className="gauges">
            {gauges.gauges.map(g => (
              <div className="gauge" key={g.name} title={g.title}>
                <div className="gauge-name">{g.name}</div>
                <div className="gauge-head">
                  <span><span className="gauge-total">{g.total}h</span><span className="muted"> of {g.expected}h{g.soFar ? ' so far' : ''}</span></span>
                  <span className={`gauge-pct${g.pct > 100 ? ' warn' : ''}`}>{g.pct}%</span>
                </div>
                <div className="gauge-bar" role="img" aria-label={`${g.name}: ${g.total} hours of ${g.expected} expected`}>
                  <span className="seen" style={{width: g.measuredW}} />
                  <span className="reported" style={{width: g.reportedW}} />
                  <span className="over" style={{width: g.overW}} />
                  <span className="mark" style={{left: g.markX}} />
                </div>
                <p className="faint">{g.basis}</p>
              </div>
            ))}
          </div>
        )}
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
                <span key={t.days[i].day} className={`cell${c.level ? ` l${c.level}` : ''}${c.future && !c.worked ? ' future' : ''}${c.reported ? ' reported' : ''}`} title={c.title || undefined}>
                  {c.label && <span className="hours">{c.label}</span>}
                  {c.done.length > 0 && <span className="dot" />}
                </span>
              ))}
            </div>
          ))}
          {t.lanes.length > 0 && [['clock', 'Clock time'], ['across', 'Across projects']].map(([key, name]) => (
            <div className={`tl-row tl-total ${key}`} style={cols} key={key}>
              <span>{name}</span>
              {t.totals[key].map((d, i) => <span key={t.days[i].day} title={d.title || undefined}><span className="total-hours">{d.label}</span></span>)}
            </div>
          ))}
          <div className="legend">
            <span>Less<span className="ramp" aria-hidden="true"><span className="key l1" /><span className="key l2" /><span className="key l3" /><span className="key l4" /></span>More hours on that project: estimated from your commits and Claude turns</span>
            <span><span className="key reported" />Includes time you reported</span>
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
        {notes.filter(n => !n.quiet).map(n => <Note key={n.project} n={n} />)}
      </section>
      {quiet.length > 0 && <p className="quiet faint">No activity {scale === 'week' ? 'this week' : 'this month'}: {quiet.join(', ')}</p>}
    </main>
  );
}
