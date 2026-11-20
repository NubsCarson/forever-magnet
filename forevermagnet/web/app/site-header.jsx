import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import ClientIcon from "./client-icon.jsx";
import ConnectionSettings from "./connection-settings.jsx";
import "./client-commandbar.css";

const donationAddress = (import.meta.env.VITE_FM_DONATION_ADDRESS || "").trim();

export default function SiteHeader({
  archive, archiveLink, busy, goHome, openPublish, pane, openInscription, openWorkspaces, downloadArchive, stopDownload, copy,
  onSaveConnections, onResetConnections,
}) {
  const about = useRef(null);
  const closeAbout = useRef(null);
  const donationField = useRef(null);
  const donationRequest = useRef(null);
  const menuBar = useRef(null);
  const menuTrigger = useRef(null);
  const popup = useRef(null);
  const menuId = useId();
  const [openMenu, setOpenMenu] = useState(null);
  const [donationStatus, setDonationStatus] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const groups = [
    { label: "Tools", commands: [{ label: "Settings", icon: "settings", run: () => setSettingsOpen((open) => !open), disabled: busy }] },
    { label: "Help", commands: [
      { label: "Agent guide", icon: "link",
        run: () => window.open(new URL("./skill.md", document.baseURI), "_blank", "noopener,noreferrer") },
      { label: "About Forever Magnet", icon: "help", run: showAbout },
    ] },
  ];

  function showAbout() {
    if (about.current.open) return;
    donationRequest.current = null;
    setDonationStatus("");
    about.current.showModal();
    closeAbout.current.focus();
  }

  async function copyDonation() {
    if (donationRequest.current) return;
    const request = {};
    donationRequest.current = request;
    setDonationStatus("pending");
    const copied = await copy(donationAddress, "donation");
    if (donationRequest.current !== request || !about.current?.open) return;
    donationRequest.current = null;
    setDonationStatus(copied ? "copied" : "failed");
    if (!copied) {
      donationField.current.focus();
      donationField.current.select();
    }
  }

  function closeMenu() {
    setOpenMenu(null);
    menuTrigger.current?.focus();
  }

  function showMenu(label, trigger, last = false) {
    menuTrigger.current = trigger;
    setOpenMenu({ label, last });
  }

  useLayoutEffect(() => {
    if (openMenu) (openMenu.last ? popup.current?.lastElementChild : popup.current?.firstElementChild)?.focus();
  }, [openMenu]);

  useEffect(() => {
    if (!openMenu) return;
    function dismiss(event) {
      if (!menuBar.current?.contains(event.target)) setOpenMenu(null);
    }
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [openMenu]);

  return (
    <header className="client-header">
      <div className="commandbar-title">
        <a className="commandbar-brand" href="./" aria-label="Forever Magnet home" onClick={(event) => {
          if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          event.preventDefault();
          goHome();
        }}>
          <img src="./forever-magnet.svg" width="30" height="30" alt="" />Forever Magnet
        </a>
      </div>
      <nav className="site-navigation" aria-label="Forever Magnet">
        <button type="button" aria-current={pane === "board" ? "page" : undefined} disabled={busy} onClick={goHome}>Browse</button>
        <button type="button" aria-current={pane === "draft" ? "page" : undefined} disabled={busy} onClick={openPublish}>Publish</button>
        <button type="button" aria-current={pane === "lookup" ? "page" : undefined} disabled={busy} onClick={openInscription}>Import magnet</button>
        <button type="button" aria-current={pane === "workspace" ? "page" : undefined} disabled={busy} onClick={openWorkspaces}>Workspaces</button>
      </nav>
      <nav className="commandbar-menus" aria-label="Application menus" ref={menuBar}>
        {groups.map(({ label, commands }) => {
          const expanded = openMenu?.label === label;
          const popupId = `${menuId}-${label.toLowerCase()}`;
          return <div className="commandbar-menu" key={label}
            onBlur={(event) => {
              if (expanded && !event.currentTarget.contains(event.relatedTarget)) setOpenMenu(null);
            }}>
            <button type="button" aria-expanded={expanded} aria-haspopup="menu" aria-controls={popupId}
              onClick={(event) => {
                if (expanded) closeMenu();
                else showMenu(label, event.currentTarget);
              }}
              onKeyDown={(event) => {
                if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
                event.preventDefault();
                showMenu(label, event.currentTarget, event.key === "ArrowUp");
              }}>{label}</button>
            <div id={popupId} className="commandbar-popup" role="menu" aria-label={label} hidden={!expanded}
              ref={expanded ? popup : null} onKeyDown={(event) => {
                const { key } = event;
                if (key === "Escape" || (key === "Tab" && event.shiftKey)) {
                  event.preventDefault();
                  closeMenu();
                  return;
                }
                const items = Array.from(event.currentTarget.children);
                const index = items.indexOf(event.target);
                let next;
                if (key === "ArrowDown") next = (index + 1) % items.length;
                else if (key === "ArrowUp") next = (index - 1 + items.length) % items.length;
                else if (key === "Home") next = 0;
                else if (key === "End") next = items.length - 1;
                else return;
                event.preventDefault();
                items[next].focus();
              }}>
              {commands.map((command) => <button type="button" role="menuitem" key={command.label} tabIndex={-1}
                aria-disabled={command.disabled || undefined} onClick={() => {
                  if (command.disabled) return;
                  closeMenu();
                  command.run();
                }}>
                <ClientIcon name={command.icon} />{command.label}
              </button>)}
            </div>
          </div>;
        })}
      </nav>
      <div className="commandbar-tools" role="group" aria-label="Archive controls">
        {archive && <>
          <button type="button" disabled={busy} onClick={downloadArchive}>Download</button>
          {stopDownload && <button type="button" onClick={stopDownload}>Stop</button>}
          <button type="button" disabled={!archiveLink} onClick={() => copy(archiveLink, "share")}>Copy Link</button>
        </>}
        {groups.flatMap(({ commands }) => commands).filter(({ label }) => label !== "Agent guide").map(({ label, icon, disabled, run }) => (
          <button type="button" key={label} aria-label={label} title={label} data-command={icon}
            disabled={disabled} onClick={run}>
            <ClientIcon name={icon} size={22} />
          </button>
        ))}
      </div>
      {settingsOpen && <ConnectionSettings busy={busy} onSaveConnections={onSaveConnections}
        onResetConnections={onResetConnections} onClose={() => setSettingsOpen(false)} />}
      <dialog className="commandbar-dialog" ref={about} aria-labelledby="about-title">
        <div className="commandbar-dialog-title"><h2 id="about-title">About Forever Magnet</h2></div>
        <div className="commandbar-dialog-body">
          <div className="commandbar-dialog-brand"><img src="./forever-magnet.svg" width="44" height="44" alt="" />
            <div><strong>Forever Magnet</strong><span>Archives on Solana</span></div>
          </div>
          <p>Built by the IQ Labs community for the IQ Labs community</p>
          <p><span lang="ko">이끌림</span> (ikkeullim) · the feeling of being drawn to something.</p>
          <p>Run your own IQ Gateway and add its URL in Settings to share the work of serving archive reads.
            A standalone Forever Magnet peer can serve the same archives to BitTorrent clients.</p>
          <p><a href="https://github.com/IQCoreTeam/iq-gateway#quick-start" target="_blank" rel="noreferrer">Run an IQ Gateway</a></p>
          <p><a href="https://www.apache.org/licenses/LICENSE-2.0" target="_blank" rel="noreferrer">Apache License 2.0</a></p>
          {donationAddress && <section className="commandbar-donation">
            <h3>Support development</h3>
            <label htmlFor="donation-address">Optional Solana donation address</label>
            <div>
              <input id="donation-address" ref={donationField} readOnly value={donationAddress}
                onFocus={(event) => event.currentTarget.select()} />
              <button type="button" aria-disabled={donationStatus === "pending" || undefined} onClick={copyDonation}>
                {donationStatus === "copied" ? "Copied" : donationStatus === "pending" ? "Copying…" : "Copy address"}
              </button>
            </div>
            <div className="visually-hidden" role="status">{donationStatus === "copied" ? "Donation address copied." : ""}</div>
            {donationStatus === "failed" && <p role="status">The address is selected. Copy it manually.</p>}
          </section>}
          <form method="dialog" className="commandbar-dialog-actions"><button ref={closeAbout} type="submit">Close</button></form>
        </div>
      </dialog>
    </header>
  );
}
