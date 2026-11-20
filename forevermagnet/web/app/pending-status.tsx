import type { ReactNode } from "react";

export default function PendingStatus({ children }: { children: ReactNode }) {
  return <p className="pending-status" role="status">
    <span className="pending-status-track" aria-hidden="true" />
    <span>{children}</span>
  </p>;
}
