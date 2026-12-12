import type { ConnectionActions, Pane } from "./ui-types.ts";
import type { BoardView } from "./board-location.ts";
import type { WalletOption } from "./publisher.ts";
import type { ReactNode } from "react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import ConnectionSettings from "./connection-settings.tsx";
import { DONATION_ADDRESS, surfpoolWalletEnabled } from "./gateway.ts";
import { copyToClipboard } from "./navigation.ts";
import "./client-commandbar.css";

interface SiteHeaderProps extends ConnectionActions {
  busy: boolean;
  uploadPending: boolean;
  walletAddress: string | null;
  walletName: string | null;
  wallets: readonly WalletOption[];
  walletPickerOpen: boolean;
  onCloseWalletPicker(): void;
  connecting: boolean;
  walletError: ReactNode;
  connect(walletId?: string): Promise<void>;
  disconnect(): Promise<void>;
  pane: Pane;
  boardView: BoardView;
  goHome(): void;
  openBrowse(): void;
  openRecent(): void;
  openPublish(): void;
}

const IQ_GATEWAY_GUIDE_URL = "https://github.com/IQCoreTeam/iq-gateway#quick-start";
const SOURCE_LINKS = [
  {
    label: "On-chain (IQLabs)",
    href: "https://git.iqlabs.dev/Axo6KLwdT9ecCMMT3DMQTh67xxoiGdpusJwZdVoGJGLW/forever-magnet",
    testId: "source-link-onchain",
  },
  {
    label: "GitHub",
    href: "https://github.com/NubsCarson/forevermagnet.sol",
    testId: "source-link-github",
  },
] as const;

function safeWalletIcon(icon?: string) {
  return icon && (/^data:image\/(?:png|jpeg|webp|gif|svg\+xml);/i.test(icon) || /^https:\/\//i.test(icon)) ? icon : undefined;
}

export default function SiteHeader({
  busy, uploadPending, walletAddress, walletName, wallets, walletPickerOpen, onCloseWalletPicker,
  connecting, walletError, connect, disconnect,
  goHome, openBrowse, openRecent, openPublish, pane, boardView,
  onSaveConnections, onResetConnections,
}: SiteHeaderProps) {
  const about = useRef<HTMLDialogElement>(null);
  const closeAbout = useRef<HTMLButtonElement>(null);
  const walletDialog = useRef<HTMLDialogElement>(null);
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
    const copied = await copyToClipboard(DONATION_ADDRESS);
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
    const dialog = walletDialog.current;
    if (!dialog) return;
    if (walletPickerOpen) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [walletPickerOpen]);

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
        <nav className="classic-nav masthead-navigation" aria-label="Torrent index">
          <button className="classic-link" type="button"
            aria-current={pane === "board" && boardView === "home" ? "page" : undefined}
            disabled={navigationDisabled} onClick={goHome}>Search Torrents</button>
          <button className="classic-link" type="button"
            aria-current={pane === "board" && (boardView === "categories" || boardView === "browse") ? "page" : undefined}
            disabled={navigationDisabled} onClick={openBrowse}>Browse Torrents</button>
          <button className="classic-link" type="button"
            aria-current={pane === "board" && boardView === "recent" ? "page" : undefined}
            disabled={navigationDisabled} onClick={openRecent}>Recent Torrents</button>
          <button className="classic-link" type="button"
            aria-current={pane === "add" || pane === "draft" || pane === "convert" ? "page" : undefined}
            disabled={navigationDisabled} onClick={openPublish}>Add torrent</button>
        </nav>
      <div className="commandbar-tools" role="group" aria-label="Site controls">
        {walletAddress ? <div className="commandbar-wallet">
          <span title={walletName ? `${walletName} · ${walletAddress}` : walletAddress}>
            {surfpoolWalletEnabled && "Test wallet · "}{walletAddress.slice(0, 4)}…{walletAddress.slice(-4)}
          </span>
          <button type="button" className="classic-link wallet-disconnect" disabled={busy || connecting}
            onClick={() => void disconnect()}>Disconnect</button>
        </div> : <button type="button" className="classic-link" aria-label={surfpoolWalletEnabled ? "Connect test wallet" : "Connect Wallet"} disabled={busy || connecting}
          onClick={() => void connect()}>{connecting ? "[Connecting…]" : surfpoolWalletEnabled ? "[Connect test wallet]" : "[Connect Wallet]"}</button>}
        <button className="classic-link" type="button" ref={settingsTrigger} disabled={busy} aria-expanded={settingsOpen}
          aria-controls={settingsOpen ? "connection-settings" : undefined}
          onClick={() => setSettingsOpen((open) => !open)}>Settings</button>
        <div className="commandbar-menu" ref={help} onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setMenuFocus(null);
        }}>
          <button className="classic-link" type="button" ref={helpTrigger} aria-expanded={Boolean(menuFocus)} aria-haspopup="menu" aria-controls={menuId}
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
      {walletError && <p className="error wallet-feedback" role="alert">{walletError}</p>}
      {settingsOpen && <ConnectionSettings busy={busy} onSaveConnections={onSaveConnections}
        onResetConnections={onResetConnections} onClose={closeSettings} />}
      <dialog className="commandbar-dialog" ref={walletDialog} aria-labelledby="wallet-picker-title"
        onCancel={(event) => { event.preventDefault(); onCloseWalletPicker(); }}>
        <div className="commandbar-dialog-title"><h2 id="wallet-picker-title">Choose a Solana wallet</h2></div>
        <div className="commandbar-dialog-body">
          <p className="muted">Select a detected Wallet Standard or browser Solana wallet.</p>
          <div className="wallet-picker-list">
            {wallets.map((option) => {
              const icon = safeWalletIcon(option.icon);
              return <button key={option.id} type="button" className="wallet-picker-option"
                disabled={busy || connecting} onClick={() => void connect(option.id)}>
                {icon && <img src={icon} width="20" height="20" alt="" />}
                <strong>{option.name}</strong>
                <span>{option.standard ? "Wallet Standard" : "Browser wallet"}</span>
              </button>;
            })}
          </div>
          <div className="commandbar-dialog-actions">
            <span />
            <button type="button" onClick={onCloseWalletPicker}>Cancel</button>
          </div>
        </div>
      </dialog>
      <dialog className="commandbar-dialog" ref={about} aria-labelledby="about-title">
        <div className="commandbar-dialog-title"><h2 id="about-title">About Forever Magnet</h2></div>
        <div className="commandbar-dialog-body">
          <div className="commandbar-dialog-brand"><img className="commandbar-ship" src="./forever-magnet-engraved.webp" width="44" height="42" alt="" />
            <div><strong>Forever Magnet</strong><span>Archives on Solana</span></div>
          </div>
          <p>Share a file without keeping your computer online to seed it. Your upload pays to record the file on Solana
            with IQ Code-In. Its Forever Magnet page lets anyone recover and verify the file through a gateway or an RPC that retains its history.</p>
          <p>For seeded archives, both <code>magnet:?</code> links (via the built-in BitTorrent Forever Seeder) and <code>.torrent</code> files
            work in qBittorrent or Transmission even with 0 other peers, backed by IQ Gateway + Solana whenever a reachable gateway can read the archive.</p>
          <p>Run your own IQ Gateway and add its URL in Settings to share the work of serving archive reads.{" "}
            <a href={IQ_GATEWAY_GUIDE_URL} target="_blank" rel="noopener noreferrer">Run an IQ Gateway</a>
          </p>
          <section className="commandbar-source" aria-labelledby="about-source-title">
            <h3 id="about-source-title">View source</h3>
            <div className="commandbar-source-links">
              {SOURCE_LINKS.map(({ label, href, testId }) => (
                <a key={testId} href={href} target="_blank" rel="noopener noreferrer" data-testid={testId}>
                  <span>{label}</span>
                  <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2.1"
                    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
                    <path d="M7 7h10v10" />
                    <path d="M7 17 17 7" />
                  </svg>
                </a>
              ))}
            </div>
          </section>
          {DONATION_ADDRESS && <section className="commandbar-donation">
            <h3>Support development</h3>
            <label htmlFor="donation-address">Optional Solana donation address</label>
            <div>
              <input id="donation-address" ref={donationField} readOnly value={DONATION_ADDRESS}
                onFocus={(event) => event.currentTarget.select()} />
              <button type="button"
                aria-disabled={donationStatus === "pending" || undefined} onClick={copyDonation}>
                {donationStatus === "copied" ? "Copied" : donationStatus === "pending" ? "Copying…" : "Copy address"}
              </button>
            </div>
            <div className="visually-hidden" role="status">{donationStatus === "copied" ? "Donation address copied." : ""}</div>
            {donationStatus === "failed" && <p role="status">The address is selected. Copy it manually.</p>}
          </section>}
          <form method="dialog" className="commandbar-dialog-actions">
            <p className="muted"><span lang="ko">이끌림</span> (ikkeullim) · the feeling of being drawn to something.</p>
            <button ref={closeAbout} type="submit">Close</button>
          </form>
        </div>
      </dialog>
    </header>
  );
}
