const icons = {
  add: <><path d="M3.5 3.5h9l5 5v12h-14z" fill="#f8f4e5" stroke="#5b6052" /><path d="M12.5 3.5v5h5M6.5 11.5h5m-5 3h3" fill="none" stroke="#848573" /><path d="M12.5 12.5h9v9h-9z" fill="#71924e" stroke="#3a542a" /><path d="M17 14.5v5m-2.5-2.5h5" stroke="#fff" strokeWidth="1.5" /></>,
  addLink: <><path d="m8 10 4.5-4.5a3.5 3.5 0 0 1 5 5l-.8.8m-4 4-2.2 2.2a3.5 3.5 0 0 1-5-5L8 10m.3 4.5 6-6" fill="none" stroke="#35668b" strokeWidth="2" strokeLinecap="round" /><path d="M13.5 13.5h8v8h-8z" fill="#608e3d" stroke="#3c6022" /><path d="M17.5 15v5M15 17.5h5" stroke="white" strokeWidth="1.5" /></>,
  save: <><path d="M4.5 16.5h15l2 4.5h-19z" fill="#b7beaa" stroke="#51594c" /><path d="M8 19h4m5.5 0h1" stroke="#51594c" /><path d="M9.5 2.5h5v7h3.8L12 15.8 5.7 9.5h3.8z" fill="#809859" stroke="#40552d" /></>,
  stop: <><rect x="5" y="5" width="14" height="14" rx="1" fill="#ca625b" stroke="#963e37" /><path d="M7 7h10" stroke="#f19890" /></>,
  link: <path d="m8.5 10.5 4.7-4.7a3.5 3.5 0 0 1 5 5l-2.4 2.4m-.3.3-4.7 4.7a3.5 3.5 0 0 1-5-5l2.4-2.4M8.7 15.3l6.6-6.6" fill="none" stroke="#526b63" strokeWidth="2" strokeLinecap="round" />,
  list: <><path d="M4.5 4.5h15v15h-15z" fill="#aeb5a2" stroke="#555e4a" /><path d="M4.5 5.5h15v3.5h-15m0 3h15v4h-15" fill="#dee2d3" stroke="#555e4a" /><path d="M7.5 7.2h2m-2 6.8h2" stroke="#60794b" strokeWidth="1.5" /></>,
  draft: <><path d="M5.5 2.5h8l5 5v14h-13z" fill="#f3ebd2" stroke="#716344" /><path d="M13.5 2.5v5h5M8.5 11.5h7m-7 4h5" fill="none" stroke="#897649" /></>,
  archive: <><path d="M5 8h14v13H5z" fill="#aabe9e" stroke="#506147" /><path d="M3.5 4.5h17v4h-17z" fill="#d9e0cc" stroke="#506147" /><path d="M9 13h6" stroke="#506147" strokeWidth="1.5" /></>,
  settings: <><path d="m10 3 .5 2.5h3L14 3l3 1.7-.8 2.4 1.6 1.6 2.4-.8 1.7 3-2 1.5v2.3l2 1.5-1.7 3-2.4-.8-1.6 1.6.8 2.4-3 1.7-.5-2.5h-3L10 24l-3-1.7.8-2.4-1.6-1.6-2.4.8-1.7-3 2-1.5v-2.3l-2-1.5 1.7-3 2.4.8 1.6-1.6L7 4.7z" transform="translate(1 -.3) scale(.9)" fill="#c9d4df" stroke="#5c7187" /><circle cx="12" cy="12" r="3.2" fill="#f7f7f7" stroke="#5c7187" /></>,
  help: <><circle cx="12" cy="12" r="8.5" fill="#dce0cd" stroke="#626a52" /><path d="M9 9a3 3 0 1 1 4.8 2.4c-1.2.8-1.8 1.3-1.8 2.6m0 2v1.5" fill="none" stroke="#435132" strokeWidth="1.6" /></>,
};

export default function ClientIcon({ name, size = 16 }: { name: keyof typeof icons; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">{icons[name]}</svg>;
}
