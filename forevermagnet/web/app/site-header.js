// Modified for Forever Seed branding.
import Link from "next/link";

export default function SiteHeader({ active, connection, connected }) {
  return (
    <header className="top">
      <Link className="brand" href="/" aria-label="Forever Seed home">
        <span className="brand-icon" aria-hidden="true"><span /></span>
        <span>Forever <span className="brand-light">Seed</span></span>
      </Link>
      <nav className="site-nav" aria-label="Main navigation">
        <Link href="/" aria-current={active === "publish" ? "page" : undefined}>Publish</Link>
        <Link href="/torrents" aria-current={active === "torrents" ? "page" : undefined}>Torrents</Link>
      </nav>
      <div className="connection"><i className={connected === true ? "up" : connected === false ? "down" : ""} />
        {connection}
      </div>
    </header>
  );
}
