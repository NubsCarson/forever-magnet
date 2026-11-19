import React from "react";

const icons = {
  add: <><path d="M3 3h10l5 5v13H3z" fill="#ecf2fc" stroke="#5a75a0" /><path d="M13 3v5h5" fill="none" stroke="#5a75a0" /><circle cx="17" cy="16" r="6" fill="#378649" stroke="#246433" /><path d="M17 13v6m-3-3h6" stroke="white" /></>,
  open: <><path d="M3 8a1 1 0 0 1 1-1h6l2 2h8v10H3z" fill="#dfad55" stroke="#a0752e" /><path d="M4 12h18l-3 7H3z" fill="#f9d084" stroke="#a0752e" /><path d="M12 4h7m-3-3 3 3-3 3" fill="none" stroke="#3b6192" /></>,
  magnet: <><path d="M4 3h5v9a3 3 0 0 0 6 0V3h5v9a8 8 0 0 1-16 0z" fill="#b8493e" stroke="#87352d" /><path d="M4 8h5m6 0h5" stroke="#fff1e9" strokeWidth="3" /></>,
  save: <><path d="M4 3h10l5 5v13H4z" fill="#eaf1fc" stroke="#54729c" /><path d="M14 3v5h5" fill="none" stroke="#54729c" /><path d="M11 9v8m-3-3 3 3 3-3" fill="none" stroke="#397044" strokeWidth="2" /></>,
  link: <><path d="M9 8l3-3a4 4 0 0 1 6 6l-3 3m0 2-3 3a4 4 0 0 1-6-6l3-3m-1 6 8-8" fill="none" stroke="#4a6392" strokeWidth="2" /></>,
  list: <><path d="M3 5h18v14H3z" fill="#eaf1fc" stroke="#607c9d" /><path d="M6 9h12M6 13h12M6 16h8" stroke="#4a6892" /></>,
  draft: <><path d="M5 3h8l5 5v13H5z" fill="#fff0ca" stroke="#906a27" /><path d="M13 3v5h5M8 12h7m-7 4h5" fill="none" stroke="#906a27" /></>,
  archive: <><path d="M5 8h14v13H5z" fill="#cddcce" stroke="#4e7655" /><path d="M4 4h16v5H4z" fill="#e8f2e4" stroke="#4e7655" /><path d="M9 13h6" stroke="#4e7655" /></>,
};

export default function ClientIcon({ name, size = 16 }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">{icons[name]}</svg>;
}
