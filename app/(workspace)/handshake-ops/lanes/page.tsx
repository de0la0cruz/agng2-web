import Link from "next/link";

import { LaneTrafficDashboard } from "../../../../components/lane-traffic-dashboard";

export default function LaneTrafficPage() {
  return (
    <div className="page handshake-ops-page lane-traffic-page">
      <div className="page-heading">
        <div>
          <p className="eyebrow">Forty-five-lane Petri dish</p>
          <h1>Lane traffic</h1>
          <p>
            Current, evidence-classified activity across four Codex, twenty-five Claude, and sixteen
            Grok lanes. Unknown or stale activity fails closed to yellow.
          </p>
        </div>
        <div className="pill">
          <span className="pulse-dot" aria-hidden="true" />
          local · read only
        </div>
      </div>

      <nav className="ops-subnav" aria-label="Operations dashboard views">
        <Link className="ops-subnav-link" href="/handshake-ops">
          Milestone funnel
        </Link>
        <Link aria-current="page" className="ops-subnav-link active" href="/handshake-ops/lanes">
          45-lane traffic
        </Link>
      </nav>

      <LaneTrafficDashboard />
    </div>
  );
}
