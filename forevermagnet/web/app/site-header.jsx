import React, { useRef } from "react";
import ClientIcon from "./client-icon.jsx";

const donationAddress = (import.meta.env.VITE_FM_DONATION_ADDRESS || "").trim();

export default function SiteHeader({ archive, busy, copied, addFile, openInscription, openWorkspaces, copy }) {
  const about = useRef(null);
  return (
    <header className="client-header">
      <div className="titlebar">
        <a className="brand" href="./" aria-label="Forever Seed home">
          <img src="./forever-seed.svg" width="21" height="21" alt="" />Forever Seed
        </a>
        <span className="title-network">Solana / BitTorrent v1</span>
      </div>
      <div className="toolbar" role="group" aria-label="Archive controls">
        <button type="button" disabled={busy} onClick={addFile}><ClientIcon name="add" size={22} /> Add file</button>
        <button type="button" disabled={busy} onClick={openInscription}><ClientIcon name="open" size={22} /> Open inscription</button>
        <button type="button" disabled={busy} onClick={openWorkspaces}>
          <ClientIcon name="list" size={22} /> Workspaces
        </button>
        <span className="toolbar-rule" aria-hidden="true" />
        <button type="button" className="archive-action" title="Copy magnet" disabled={!archive}
          onClick={() => copy(archive.magnet, "magnet")}>
          <ClientIcon name="magnet" size={21} /><span>{copied === "magnet" ? "Magnet copied" : "Copy magnet"}</span>
        </button>
        {archive ? <a className="archive-action" title="Save .torrent" href={archive.torrent}>
          <ClientIcon name="save" size={21} /><span>Save .torrent</span>
        </a> : <button type="button" className="archive-action" title="Save .torrent" disabled>
          <ClientIcon name="save" size={21} /><span>Save .torrent</span>
        </button>}
        <button type="button" className="archive-action" title="Copy share link" disabled={!archive}
          onClick={() => copy(window.location.href, "share")}>
          <ClientIcon name="link" size={21} /><span>{copied === "share" ? "Link copied" : "Copy share link"}</span>
        </button>
        <button type="button" className="about-action" onClick={() => about.current.showModal()}
          title="About Forever Seed" aria-label="About Forever Seed">?</button>
      </div>
      <dialog className="about-dialog" ref={about} aria-labelledby="about-title">
        <div className="about-titlebar"><h2 id="about-title">About Forever Seed</h2></div>
        <div className="about-body">
          <div className="about-brand"><img src="./forever-seed.svg" width="40" height="40" alt="" />
            <div><strong>Forever Seed</strong><span>BitTorrent archives on Solana</span></div>
          </div>
          <p>Built in the IQ Labs community for people who keep torrents alive.</p>
          <p><a href="https://www.apache.org/licenses/LICENSE-2.0" target="_blank" rel="noreferrer">Apache License 2.0</a></p>
          {donationAddress && <section className="donation">
            <h3>Support development</h3>
            <label htmlFor="donation-address">Optional Solana donation address</label>
            <div>
              <input id="donation-address" readOnly value={donationAddress}
                onFocus={(event) => event.currentTarget.select()} />
              <button type="button" onClick={() => copy(donationAddress, "donation")}>
                {copied === "donation" ? "Copied" : "Copy address"}
              </button>
            </div>
            {copied === "failure" && <p role="status">Select the address to copy it manually.</p>}
          </section>}
          <form method="dialog" className="about-actions"><button type="submit" autoFocus>Close</button></form>
        </div>
      </dialog>
    </header>
  );
}
