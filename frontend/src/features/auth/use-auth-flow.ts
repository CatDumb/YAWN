"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

import {
  normalizeEmail,
  requestOtp as requestOtpCall,
  submitAccessRequest as submitAccessRequestCall,
  type AccessRequestValues,
  verifyOtp as verifyOtpCall,
} from "./api";
import { isCurrentUser } from "./contracts";
import { rawDetail } from "../../lib/errors";
import { messagesFor } from "../../lib/i18n";
import { apiMessage } from "../../lib/labels";
import { useLanguage } from "../../lib/preferences";

/** Kept as a key, so the text follows a language switch. */
type Message = {
  key: keyof ReturnType<typeof messagesFor>["auth"];
  detail?: string | null;
};
type AuthView = "access-request" | "access-confirmed" | "login";

export const OTP_LENGTH = 6;
const OTP_RESEND_SECONDS = 60;

export function useAuthFlow() {
  const router = useRouter();
  const copy = messagesFor(useLanguage()).auth;
  const [view, setView] = useState<AuthView>("access-request");
  const [notice, setNotice] = useState<Message | null>(null);
  const [error, setError] = useState<Message | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [loginEmail, setLoginEmail] = useState("");
  const [challengeId, setChallengeId] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [otpError, setOtpError] = useState<Message | null>(null);
  const [otpRequested, setOtpRequested] = useState(false);
  const [resendSecondsRemaining, setResendSecondsRemaining] = useState(0);

  useEffect(() => {
    if (resendSecondsRemaining <= 0) return;
    const timer = window.setInterval(() => {
      setResendSecondsRemaining((current) => Math.max(0, current - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendSecondsRemaining]);

  async function submitAccessRequest(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const values: AccessRequestValues = {
      email: String(data.get("email") ?? "").trim(),
      first_name: String(data.get("first_name") ?? "").trim(),
      last_name: String(data.get("last_name") ?? "").trim(),
    };
    if (
      !event.currentTarget.checkValidity() ||
      [values.first_name, values.last_name].some((name) => name.length > 150)
    ) {
      return;
    }
    setError(null);
    setNotice(null);
    setIsSubmitting(true);
    try {
      const response = await submitAccessRequestCall(values);
      if (!response.ok) {
        setError({ key: "requestFailed", detail: await rawDetail(response) });
        return;
      }
      setView("access-confirmed");
    } catch {
      setError({ key: "requestOffline" });
    } finally {
      setIsSubmitting(false);
    }
  }

  async function requestOtpForEmail(email: string) {
    setError(null);
    setNotice(null);
    setOtpError(null);
    setIsSubmitting(true);
    try {
      const response = await requestOtpCall(email);
      if (!response.ok) {
        setError({
          key: "codeRequestFailed",
          detail: await rawDetail(response),
        });
        return;
      }
      const data: unknown = await response.json();
      const returnedChallengeId =
        typeof data === "object" &&
        data !== null &&
        "challenge_id" in data &&
        typeof data.challenge_id === "string"
          ? data.challenge_id
          : "";
      if (!returnedChallengeId) {
        setError({ key: "codeRequestFailed" });
        return;
      }
      setLoginEmail(email);
      setChallengeId(returnedChallengeId);
      setOtpCode("");
      setOtpRequested(true);
      setResendSecondsRemaining(OTP_RESEND_SECONDS);
      setNotice({ key: "codeSent" });
    } catch {
      setError({ key: "codeRequestOffline" });
    } finally {
      setIsSubmitting(false);
    }
  }

  async function requestOtp(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = String(
      new FormData(event.currentTarget).get("email") ?? "",
    ).trim();
    await requestOtpForEmail(normalizeEmail(email));
  }

  async function resendOtp() {
    if (isSubmitting || resendSecondsRemaining > 0 || !loginEmail) return;
    await requestOtpForEmail(loginEmail);
  }

  async function verifyOtp(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    setOtpError(null);
    if (!new RegExp(`^\\d{${OTP_LENGTH}}$`).test(otpCode)) {
      setOtpError({ key: "codeFormat" });
      return;
    }
    setIsSubmitting(true);
    try {
      const response = await verifyOtpCall(challengeId, loginEmail, otpCode);
      if (!response.ok) {
        setError({ key: "codeRejected", detail: await rawDetail(response) });
        return;
      }
      const data: unknown = await response.json();
      if (!isCurrentUser(data)) {
        setError({ key: "signInFailed" });
        return;
      }
      router.replace("/dashboard");
    } catch {
      setError({ key: "verifyOffline" });
    } finally {
      setIsSubmitting(false);
    }
  }

  function setOtpValue(value: string) {
    setOtpError(null);
    setOtpCode(value.replace(/\D/g, "").slice(0, OTP_LENGTH));
  }

  function showLogin() {
    setError(null);
    setNotice(null);
    setOtpError(null);
    setOtpRequested(false);
    setResendSecondsRemaining(0);
    setView("login");
  }

  function showAccessRequest() {
    setError(null);
    setNotice(null);
    setOtpError(null);
    setOtpRequested(false);
    setResendSecondsRemaining(0);
    setView("access-request");
  }

  function showEmailEntry() {
    setError(null);
    setNotice(null);
    setOtpError(null);
    setOtpRequested(false);
    setResendSecondsRemaining(0);
  }

  const text = (message: Message | null) =>
    message &&
    (message.detail
      ? apiMessage(message.detail, copy[message.key])
      : copy[message.key]);

  return {
    accessRequest: {
      submit: submitAccessRequest,
    },
    copy,
    error: text(error),
    isSubmitting,
    login: {
      email: loginEmail,
      otpCode,
      otpError: text(otpError),
      otpRequested,
      requestOtp,
      resendOtp,
      resendSecondsRemaining,
      setOtpValue,
      showEmailEntry,
      verifyOtp,
    },
    notice: text(notice),
    showAccessRequest,
    showLogin,
    view,
  };
}

export type AuthFlow = ReturnType<typeof useAuthFlow>;
