import {Check, Shuffle} from 'lucide-react';
import {dueText, riskText, weekJournal, workingOn} from './derive.mjs';

export default function WorkingOn({state}) {
  const {now, queue, blocked} = workingOn(state.tasks);
  const doneToday = now ? state.log.filter(l => l.day === state.today && l.kind === 'done' && l.project === now.project) : [];
  const journal = weekJournal(state.log, state.today);
  return (
    <main className="working">
      <div className="primary">
        {now ? (
          <section className="now" aria-labelledby="now-title">
            <div className="now-meta"><span>Now</span><span>{now.due || now.agent_when ? <>Due <strong>{dueText(now, state.today)}</strong></> : 'No date'}</span></div>
            <h1 id="now-title">{now.project} <span className="soft">{now.title === now.project ? '' : now.title}</span></h1>
            {now.agent_why && <p className="why">{now.agent_why}</p>}
            {riskText(now) && <p className="risk">{riskText(now)}</p>}
            <p className="asker">{now.asked_by ? `Asked by ${now.asked_by}` : 'Nobody named as asking'}{now.ref && <span className="mono">{now.ref}</span>}</p>
            {doneToday.length > 0 && (
              <div className="done-today">
                {doneToday.map(l => <div key={l.id}><Check size={16} aria-hidden="true" /><span><span className="muted">Done today:</span> {l.text}</span></div>)}
              </div>
            )}
          </section>
        ) : (
          <section className="now"><h1>Nothing open</h1></section>
        )}

        {queue.length > 0 && (
          <section aria-labelledby="then">
            <h2 id="then" className="label">Then</h2>
            <ol className="queue">
              {queue.map((t, i) => (
                <li key={t.id}>
                  <span className="rank">{i + 2}</span>
                  <div>
                    <span className="strong">{t.project}</span> {t.title !== t.project && <span className="soft">{t.title}</span>}
                    {t.ref && <span className="mono">{t.ref}</span>}
                    {riskText(t) && <div className="risk small">{riskText(t)}</div>}
                  </div>
                  <span className={riskText(t) ? 'when warn' : 'when'}>{dueText(t, state.today).split(',')[0]}</span>
                </li>
              ))}
            </ol>
          </section>
        )}

        {blocked.length > 0 && (
          <section aria-labelledby="blocked">
            <h2 id="blocked" className="label">Blocked</h2>
            <ol className="queue blocked">
              {blocked.map(t => (
                <li key={t.id}>
                  <span />
                  <span><span className="strong">{t.project}</span> {t.title}{t.agent_why && <>, {t.agent_why.charAt(0).toLowerCase() + t.agent_why.slice(1)}</>}</span>
                  <span className="when">{dueText(t, state.today).split(',')[0]}</span>
                </li>
              ))}
            </ol>
          </section>
        )}
      </div>

      <aside className="journal" aria-labelledby="week">
        <h2 id="week" className="label">This week</h2>
        {journal.map(d => (
          <div className="day" key={d.day}>
            <div className="day-head"><span className={d.label === 'Today' ? 'strong' : 'soft strong'}>{d.label}</span><span className="faint">{d.worked.join(', ') || 'Nothing logged'}</span></div>
            {d.switches.map(s => <div className="switch" key={s}><Shuffle size={14} aria-hidden="true" /><span>{s}</span></div>)}
            {d.done.map(l => <div className="entry" key={l.id}><span className="strong">{l.project}</span> <span className="soft">{l.text}</span></div>)}
          </div>
        ))}
      </aside>
    </main>
  );
}
