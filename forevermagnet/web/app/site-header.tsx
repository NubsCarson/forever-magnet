import type { ConnectionActions, Copy, Pane } from "./ui-types.ts";
import type { BoardView } from "./board-location.ts";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import ConnectionSettings from "./connection-settings.tsx";
import "./client-commandbar.css";

interface SiteHeaderProps extends ConnectionActions {
  busy: boolean;
  uploadPending: boolean;
  walletAddress: string | null;
  connecting: boolean;
  walletError: string;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  pane: Pane;
  boardView: BoardView;
  goHome(): void;
  openBrowse(): void;
  openRecent(): void;
  searchBoard(query: string): void;
  openPublish(): void;
  openInscription(): void;
  copy: Copy;
}

const donationAddress = (import.meta.env.VITE_FM_DONATION_ADDRESS || "").trim();

export default function SiteHeader({
  busy, uploadPending, walletAddress, connecting, walletError, connect, disconnect,
  goHome, openBrowse, openRecent, searchBoard, openPublish, pane, boardView, openInscription, copy,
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
  const navigationDisabled = busy || uploadPending;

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
      <div className="masthead-navigation">
        <nav className="classic-nav" aria-label="Forever Magnet">
          <button className="classic-link" data-icon="house" type="button" disabled={navigationDisabled} onClick={goHome}>Search Torrents</button>
          <button className="classic-link" data-icon="folder_explore" type="button"
            aria-current={pane === "board" && (boardView === "categories" || boardView === "browse") ? "page" : undefined}
            disabled={navigationDisabled} onClick={openBrowse}>Browse Torrents</button>
          <button className="classic-link" data-icon="arrow_down" type="button"
            aria-current={pane === "board" && boardView === "recent" ? "page" : undefined}
            disabled={navigationDisabled} onClick={openRecent}>Recent Torrents</button>
          <button className="classic-link" data-icon="page_white_put" type="button" aria-current={pane === "draft" ? "page" : undefined} disabled={navigationDisabled} onClick={openPublish}>Publish</button>
          <button className="classic-link" data-icon="link_add" type="button" aria-current={pane === "lookup" ? "page" : undefined} disabled={navigationDisabled} onClick={openInscription}>Import magnet</button>
        </nav>
        {(pane !== "board" || boardView === "categories") && <form className="masthead-search" role="search" onSubmit={(event) => {
          event.preventDefault();
          const query = new FormData(event.currentTarget).get("q");
          if (typeof query === "string") searchBoard(query);
        }}>
          <input type="search" name="q" aria-label="Search the torrent board" placeholder="Search torrents" disabled={navigationDisabled} />
          <button type="submit" data-icon="magnifier" disabled={navigationDisabled}>Search</button>
        </form>}
      </div>
      <div className="commandbar-tools" role="group" aria-label="Site controls">
        {walletAddress ? <div className="commandbar-wallet">
          <span title={walletAddress}>{walletAddress.slice(0, 4)}…{walletAddress.slice(-4)}</span>
          <button type="button" className="classic-link wallet-disconnect" data-icon="disconnect" disabled={busy || connecting}
            onClick={() => void disconnect()}>Disconnect</button>
        </div> : <button type="button" className="classic-link" data-icon="key" aria-label="Connect Wallet" disabled={busy || connecting}
          onClick={() => void connect()}>{connecting ? "[Connecting…]" : "[Connect Wallet]"}</button>}
        <button className="classic-link" data-icon="cog" type="button" ref={settingsTrigger} disabled={busy} aria-expanded={settingsOpen}
          aria-controls={settingsOpen ? "connection-settings" : undefined}
          onClick={() => setSettingsOpen((open) => !open)}>Settings</button>
        <div className="commandbar-menu" ref={help} onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setMenuFocus(null);
        }}>
          <button className="classic-link" data-icon="help" type="button" ref={helpTrigger} aria-expanded={Boolean(menuFocus)} aria-haspopup="menu" aria-controls={menuId}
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
            <a href="./skill.md" role="menuitem" data-icon="book_open" tabIndex={-1} target="_blank" rel="noreferrer" onClick={closeMenu}>Agent guide</a>
            <button type="button" role="menuitem" data-icon="information" tabIndex={-1} onClick={() => {
              closeMenu();
              showAbout();
            }}>About Forever Magnet</button>
          </div>
        </div>
      </div>
      {walletError && <p className="error wallet-feedback" role="alert">{walletError}</p>}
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
          {donationAddress && <section className="commandbar-donation">
            <h3>Support development</h3>
            <label htmlFor="donation-address">Optional Solana donation address</label>
            <div>
              <input id="donation-address" ref={donationField} readOnly value={donationAddress}
                onFocus={(event) => event.currentTarget.select()} />
              <button type="button" data-icon={donationStatus === "copied" ? "tick" : "page_white_copy"}
                aria-disabled={donationStatus === "pending" || undefined} onClick={copyDonation}>
                {donationStatus === "copied" ? "Copied" : donationStatus === "pending" ? "Copying…" : "Copy address"}
              </button>
            </div>
            <div className="visually-hidden" role="status">{donationStatus === "copied" ? "Donation address copied." : ""}</div>
            {donationStatus === "failed" && <p role="status">The address is selected. Copy it manually.</p>}
          </section>}
          <form method="dialog" className="commandbar-dialog-actions"><button ref={closeAbout} type="submit" data-icon="cross">Close</button></form>
        </div>
      </dialog>
    </header>
  );
}
