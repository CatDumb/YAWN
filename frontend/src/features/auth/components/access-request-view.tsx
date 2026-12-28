import type { AuthFlow } from "../use-auth-flow";

import { AuthShell } from "./auth-shell";

export function AccessRequestView({ flow }: { flow: AuthFlow }) {
  const { accessRequest, copy, error, isSubmitting, showLogin } = flow;

  return (
    <AuthShell>
      <article className="card bg-base-200 shadow-sm">
        <div className="card-body gap-5 p-6 sm:p-8">
          <h2 className="card-title">{copy.requestAccess}</h2>
          <p className="text-base-content/70">{copy.requestIntro}</p>
          {error ? (
            <div
              className="alert alert-error alert-vertical sm:alert-horizontal gap-2 text-sm"
              role="alert"
            >
              <span>{error}</span>
            </div>
          ) : null}
          <form
            aria-busy={isSubmitting}
            className="space-y-5"
            onSubmit={accessRequest.submit}
          >
            <fieldset className="fieldset">
              <legend className="fieldset-legend">{copy.firstName}</legend>
              <input
                aria-label={copy.firstName}
                className="input w-full"
                autoComplete="given-name"
                maxLength={150}
                name="first_name"
                pattern=".*\S.*"
                required
                title={copy.nameHint}
              />
            </fieldset>
            <fieldset className="fieldset">
              <legend className="fieldset-legend">{copy.lastName}</legend>
              <input
                aria-label={copy.lastName}
                className="input w-full"
                autoComplete="family-name"
                maxLength={150}
                name="last_name"
                pattern=".*\S.*"
                required
                title={copy.nameHint}
              />
            </fieldset>
            <fieldset className="fieldset">
              <legend className="fieldset-legend">{copy.email}</legend>
              <input
                aria-label={copy.email}
                className="input w-full"
                inputMode="email"
                name="email"
                placeholder={copy.emailPlaceholder}
                required
                type="email"
              />
            </fieldset>
            <div className="card-actions flex-col items-stretch gap-1 pt-1">
              <button
                className="btn btn-primary btn-block"
                disabled={isSubmitting}
                type="submit"
              >
                {isSubmitting ? (
                  <>
                    <span
                      aria-hidden="true"
                      className="loading loading-spinner loading-xs"
                    />
                    {copy.sendingRequest}
                  </>
                ) : (
                  copy.requestAccess
                )}
              </button>
              <button
                className="btn btn-link self-start px-0"
                onClick={showLogin}
                type="button"
              >
                {copy.alreadyApproved}
              </button>
            </div>
          </form>
        </div>
      </article>
    </AuthShell>
  );
}
