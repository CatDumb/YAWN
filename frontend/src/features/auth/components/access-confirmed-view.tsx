import type { AuthFlow } from "../use-auth-flow";

import { AuthShell } from "./auth-shell";

export function AccessConfirmedView({ flow }: { flow: AuthFlow }) {
  return (
    <AuthShell>
      <article className="card bg-base-200 shadow-sm">
        <div className="card-body gap-5 p-6 sm:p-8">
          <h2 className="card-title">{flow.copy.requestReceived}</h2>
          <div
            className="alert alert-success alert-vertical sm:alert-horizontal gap-2 text-sm"
            role="status"
          >
            <span>{flow.copy.requestPending}</span>
          </div>
          <p className="text-base-content/70">{flow.copy.requestNextStep}</p>
          <div className="card-actions justify-end">
            <button
              className="btn btn-primary w-full sm:w-auto"
              onClick={flow.showLogin}
              type="button"
            >
              {flow.copy.signIn}
            </button>
          </div>
        </div>
      </article>
    </AuthShell>
  );
}
