import {useState} from 'react';
import WorkingOn from './WorkingOn.jsx';
import Report from './Report.jsx';
import {parseDay} from './derive.mjs';
import {usePoll} from './poll.js';

export default function App() {
  const [view, setView] = useState('working');
  const {data, error} = usePoll('/api/state');
  const tab = (id, label) => (
    <button type="button" className="tab" aria-current={view === id ? 'page' : undefined} onClick={() => setView(id)}>{label}</button>
  );
  return (
    <div className="app">
      <header className="top">
        <nav className="tabs">{tab('working', 'Working on')}{tab('report', 'Status report')}</nav>
        {error && <span className="offline" role="status">Can't reach the Docket server</span>}
        {data && <span className="today">{parseDay(data.today).toLocaleDateString('en-GB', {weekday: 'long', day: 'numeric', month: 'long'})}</span>}
      </header>
      {!data ? null : view === 'working' ? <WorkingOn state={data} /> : <Report state={data} />}
    </div>
  );
}
