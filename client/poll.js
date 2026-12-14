import {useEffect, useState} from 'react';

// shortcut: polls every 3 s; switch to server-sent events if it ever feels laggy.
const POLL_MS = 3000;

export function usePoll(url) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let live = true;
    const load = () => fetch(url).then(r => r.ok ? r.json() : Promise.reject(r.status))
      .then(d => { if (live) { setData(d); setError(false); } })
      .catch(() => live && setError(true));
    load();
    const timer = setInterval(load, POLL_MS);
    return () => { live = false; clearInterval(timer); };
  }, [url]);
  return {data, error};
}
