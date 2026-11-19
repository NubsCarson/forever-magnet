import React from "react";

export default function SiteHeader({ wallet }) {
  const address = wallet?.address;
  return (
    <header className="top">
      <a className="brand" href="./" aria-label="Forever Seed home">
        <span className="brand-icon" aria-hidden="true"><span /></span>
        <span>Forever <span className="brand-light">Seed</span></span>
      </a>
      <nav className="site-nav" aria-label="Main navigation">
        <a href="#publish">Publish</a>
        <a href="#open">Open an inscription</a>
      </nav>
      <div className="connection" title={address ?? undefined}>
        <i className={address ? "up" : ""} aria-hidden="true" />
        {address ? `${address.slice(0, 6)}…${address.slice(-4)}` : "Wallet disconnected"}
      </div>
    </header>
  );
}
