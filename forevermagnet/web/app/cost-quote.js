// Modified for Forever Seed branding.
function sol(lamports) {
  return `${(lamports / 1_000_000_000).toLocaleString("en-US", { maximumFractionDigits: 9 })} SOL`;
}

export default function CostQuote({ quote, description, pending, onDecision }) {
  return <section className="quote" aria-label="Estimated upload cost">
    <div className="panel-head">
      <h2>Estimated upload cost</h2>
      <strong className="quote-total">{sol(quote.total_lamports)}</strong>
    </div>
    <p className="hint">{description} · {quote.transactions.toLocaleString("en-US")} transactions</p>
    <dl>
      <div><dt>Solana transaction fees</dt><dd>{sol(quote.network_lamports)}</dd></div>
      <div><dt>IQ inscription charges</dt><dd>{sol(quote.iq_lamports)}</dd></div>
      <div><dt>IQ account funding</dt><dd>{sol(quote.account_lamports)}</dd></div>
      {quote.service_lamports > 0 &&
        <div><dt>Forever Seed service fee</dt><dd>{sol(quote.service_lamports)}</dd></div>}
      {quote.service_account_funding_lamports > 0 &&
        <div><dt>One-time fee wallet funding</dt><dd>{sol(quote.service_account_funding_lamports)}</dd></div>}
    </dl>
    <p className="hint">Paid by the gateway wallet. This estimate expires 15 minutes after it is generated.</p>
    {!quote.sufficient_balance && <p className="error" role="alert">The gateway wallet has insufficient SOL for this upload.</p>}
    <div className="quote-actions">
      <button type="button" className="primary" disabled={Boolean(pending) || !quote.sufficient_balance}
        onClick={() => onDecision("publish")}>{pending === "publish" ? "Approving…" : "Publish to IQ"}</button>
      <button type="button" className="quote-cancel" disabled={Boolean(pending)}
        onClick={() => onDecision("cancel")}>{pending === "cancel" ? "Cancelling…" : "Cancel"}</button>
    </div>
  </section>;
}
