import { formatMessage } from "../../../lib/i18n";
import { OTP_LENGTH, type AuthFlow } from "../use-auth-flow";

import { AuthShell } from "./auth-shell";

export function LoginView({ flow }: { flow: AuthFlow }) {
  const { copy, error, isSubmitting, login, notice, showAccessRequest } = flow;
  const [beforeEmail, afterEmail] = copy.checkEmail.split("{email}");

  return (
    <AuthShell>
      <article className="card bg-base-200 shadow-sm">
        <div className="card-body gap-5 p-6 sm:p-8">
          <h2 className="card-title">{copy.signIn}</h2>
          <p className="text-base-content/70">{copy.signInIntro}</p>
          {error ? (
            <div
              className="alert alert-error alert-vertical sm:alert-horizontal gap-2 text-sm"
              role="alert"
            >
              <span>{error}</span>
            </div>
          ) : null}
          {notice ? (
            <div
              className="alert alert-info alert-vertical sm:alert-horizontal gap-2 text-sm"
              role="status"
            >
              <span>{notice}</span>
            </div>
          ) : null}
          {login.otpRequested ? (
            <form
              aria-busy={isSubmitting}
              className="space-y-5"
              onSubmit={login.verifyOtp}
            >
              <div className="space-y-1 text-sm">
                <p>
                  {beforeEmail}
                  <span className="font-semibold">{login.email}</span>
                  {afterEmail}
                </p>
                <p className="text-base-content/70">{copy.approvedOnly}</p>
              </div>
              <fieldset
                aria-describedby={
                  login.otpError ? "sign-in-otp-error" : undefined
                }
                aria-invalid={login.otpError ? true : undefined}
                className="fieldset"
              >
                <legend className="fieldset-legend">{copy.codeLabel}</legend>
                <label className="otp otp-lg w-full">
                  {Array.from({ length: OTP_LENGTH }, (_, index) => (
                    <span aria-hidden="true" key={index} />
                  ))}
                  <input
                    aria-describedby={
                      login.otpError ? "sign-in-otp-error" : undefined
                    }
                    aria-invalid={login.otpError ? true : undefined}
                    aria-label={copy.codeLabel}
                    autoComplete="one-time-code"
                    inputMode="numeric"
                    maxLength={OTP_LENGTH}
                    onChange={(event) => login.setOtpValue(event.target.value)}
                    pattern={`\\d{${OTP_LENGTH}}`}
                    required
                    type="text"
                    value={login.otpCode.trim()}
                  />
                </label>
                {login.otpError ? (
                  <p className="text-error mt-1 text-sm" id="sign-in-otp-error">
                    {login.otpError}
                  </p>
                ) : null}
              </fieldset>
              <button
                className="btn btn-link self-start px-0"
                disabled={isSubmitting || login.resendSecondsRemaining > 0}
                onClick={login.resendOtp}
                type="button"
              >
                {login.resendSecondsRemaining > 0
                  ? formatMessage(copy.resendIn, {
                      seconds: login.resendSecondsRemaining,
                    })
                  : copy.resend}
              </button>
              <div className="space-y-2">
                <button
                  className="btn btn-primary btn-block"
                  disabled={isSubmitting}
                  type="submit"
                >
                  {copy.verify}
                </button>
                <button
                  className="btn btn-link self-start px-0"
                  onClick={login.showEmailEntry}
                  type="button"
                >
                  {copy.useAnotherEmail}
                </button>
              </div>
            </form>
          ) : (
            <form
              aria-busy={isSubmitting}
              className="space-y-5"
              onSubmit={login.requestOtp}
            >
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
              <div className="space-y-2">
                <button
                  className="btn btn-primary btn-block"
                  disabled={isSubmitting}
                  type="submit"
                >
                  {isSubmitting ? copy.sendingCode : copy.sendCode}
                </button>
                <button
                  className="btn btn-link self-start px-0"
                  onClick={showAccessRequest}
                  type="button"
                >
                  {copy.requestAccess}
                </button>
              </div>
            </form>
          )}
        </div>
      </article>
    </AuthShell>
  );
}
