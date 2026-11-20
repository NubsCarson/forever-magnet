import type { ConnectionActions, Copy, Pane } from "./ui-types.ts";
import type { ChainArchive } from "./chain-archive.ts";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import ConnectionSettings from "./connection-settings.tsx";
import { shareUrl } from "./navigation.ts";
import "./client-commandbar.css";

interface SiteHeaderProps extends ConnectionActions {
  archive: ChainArchive | null;
  archiveLink: string | undefined;
  busy: boolean;
  pane: Pane;
  goHome(): void;
  openBrowse(): void;
  openPublish(): void;
  openInscription(): void;
  openWorkspaces(): void;
  downloadArchive(): void;
  stopDownload: (() => void) | undefined;
  copy: Copy;
}

const donationAddress = (import.meta.env.VITE_FM_DONATION_ADDRESS || "").trim();

export default function SiteHeader({
  archive, archiveLink, busy, goHome, openBrowse, openPublish, pane, openInscription, openWorkspaces, downloadArchive, stopDownload, copy,
  onSaveConnections, onResetConnections,
}: SiteHeaderProps) {
  const about = useRef<HTMLDialogElement>(null);
  const closeAbout = useRef<HTMLButtonElement>(null);
  const donationField = useRef<HTMLInputElement>(null);
  const donationRequest = useRef<symbol | null>(null);
  const help = useRef<HTMLDivElement>(null);
  const helpTrigger = useRef<HTMLButtonElement>(null);
  const settingsTrigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const [menuFocus, setMenuFocus] = useState<"first" | "last" | null>(null);
  const [donationStatus, setDonationStatus] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);

  function showAbout() {
    if (!about.current || about.current.open) return;
    donationRequest.current = null;
    setDonationStatus("");
    about.current.showModal();
    closeAbout.current?.focus();
  }

  async function copyDonation() {
    if (donationRequest.current) return;
    const request = Symbol();
    donationRequest.current = request;
    setDonationStatus("pending");
    const copied = await copy(donationAddress, "donation");
    if (donationRequest.current !== request || !about.current?.open) return;
    donationRequest.current = null;
    setDonationStatus(copied ? "copied" : "failed");
    if (!copied) {
      donationField.current?.focus();
      donationField.current?.select();
    }
  }

  function closeMenu() {
    setMenuFocus(null);
    helpTrigger.current?.focus();
  }

  function closeSettings() {
    setSettingsOpen(false);
    settingsTrigger.current?.focus();
  }

  useLayoutEffect(() => {
    if (!menuFocus) return;
    const item = menuFocus === "last" ? popup.current?.lastElementChild : popup.current?.firstElementChild;
    if (item instanceof HTMLElement) item.focus();
  }, [menuFocus]);

  useEffect(() => {
    if (!menuFocus) return;
    function dismiss(event: PointerEvent) {
      if (!(event.target instanceof Node) || !help.current?.contains(event.target)) setMenuFocus(null);
    }
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [menuFocus]);

  return (
    <header className="client-header">
      <div className="commandbar-title">
        <a className="commandbar-brand" href="./" aria-label="Forever Magnet home" onClick={(event) => {
          if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          event.preventDefault();
          goHome();
        }}>
          <img className="commandbar-ship" src="./forever-magnet-engraved.webp" width="35" height="33" alt="" />Forever Magnet
        </a>
      </div>
      <nav className="site-navigation" aria-label="Forever Magnet">
        <button type="button" aria-current={pane === "board" ? "page" : undefined} disabled={busy} onClick={openBrowse}>Browse</button>
        <button type="button" aria-current={pane === "draft" ? "page" : undefined} disabled={busy} onClick={openPublish}>Publish</button>
        <button type="button" aria-current={pane === "lookup" ? "page" : undefined} disabled={busy} onClick={openInscription}>Import magnet</button>
      </nav>
      <div className="commandbar-tools" role="group" aria-label="Archive controls">
        {archive && <>
          <button type="button" disabled={busy} onClick={downloadArchive}>Download</button>
          {stopDownload && <button type="button" onClick={stopDownload}>Stop</button>}
          <button type="button" disabled={!archiveLink} onClick={() => { if (archiveLink) void copy(archiveLink, "share"); }}>Copy Link</button>
        </>}
        <button type="button" ref={settingsTrigger} disabled={busy} aria-expanded={settingsOpen}
          aria-controls={settingsOpen ? "connection-settings" : undefined}
          onClick={() => setSettingsOpen((open) => !open)}>Settings</button>
        <div className="commandbar-menu" ref={help} onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setMenuFocus(null);
        }}>
          <button type="button" ref={helpTrigger} aria-expanded={Boolean(menuFocus)} aria-haspopup="menu" aria-controls={menuId}
            onClick={() => menuFocus ? closeMenu() : setMenuFocus("first")}
            onKeyDown={(event) => {
              if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
              event.preventDefault();
              setMenuFocus(event.key === "ArrowUp" ? "last" : "first");
            }}>Help</button>
          <div id={menuId} className="commandbar-popup" role="menu" aria-label="Help" hidden={!menuFocus}
            ref={popup} onKeyDown={(event) => {
              const { key } = event;
              if (key === "Escape" || (key === "Tab" && event.shiftKey)) {
                event.preventDefault();
                closeMenu();
                return;
              }
              const items = Array.from(event.currentTarget.children);
              const index = event.target instanceof Element ? items.indexOf(event.target) : -1;
              let next;
              if (key === "ArrowDown") next = (index + 1) % items.length;
              else if (key === "ArrowUp") next = (index - 1 + items.length) % items.length;
              else if (key === "Home") next = 0;
              else if (key === "End") next = items.length - 1;
              else return;
              event.preventDefault();
              const item = items[next];
              if (item instanceof HTMLElement) item.focus();
            }}>
            <a href="./skill.md" role="menuitem" tabIndex={-1} target="_blank" rel="noreferrer" onClick={closeMenu}>Agent guide</a>
            <button type="button" role="menuitem" tabIndex={-1} onClick={() => {
              closeMenu();
              showAbout();
            }}>About Forever Magnet</button>
          </div>
        </div>
      </div>
      {settingsOpen && <ConnectionSettings busy={busy} onSaveConnections={onSaveConnections}
        onResetConnections={onResetConnections} onClose={closeSettings} />}
      <dialog className="commandbar-dialog" ref={about} aria-labelledby="about-title">
        <div className="commandbar-dialog-title"><h2 id="about-title">About Forever Magnet</h2></div>
        <div className="commandbar-dialog-body">
          <div className="commandbar-dialog-brand"><img className="commandbar-ship" src="./forever-magnet-engraved.webp" width="44" height="42" alt="" />
            <div><strong>Forever Magnet</strong><span>Archives on Solana</span></div>
          </div>
          <p>Built by the IQ Labs community for the IQ Labs community</p>
          <p><span lang="ko">이끌림</span> (ikkeullim) · the feeling of being drawn to something.</p>
          <p>Run your own IQ Gateway and add its URL in Settings to share the work of serving archive reads.
            A standalone Forever Magnet peer can serve the same archives to BitTorrent clients.</p>
          <p><a href="https://github.com/IQCoreTeam/iq-gateway#quick-start" target="_blank" rel="noreferrer">Run an IQ Gateway</a></p>
          <p><a href={shareUrl("view", "workspaces").href} onClick={(event) => {
            if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            event.preventDefault();
            if (busy) return;
            about.current?.close();
            openWorkspaces();
          }}>Shared collections</a> let you group archive links and share them together.</p>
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
