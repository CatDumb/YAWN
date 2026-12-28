"use client";

import { useEffect } from "react";

import { AccessConfirmedView } from "../features/auth/components/access-confirmed-view";
import { AccessRequestView } from "../features/auth/components/access-request-view";
import { LoginView } from "../features/auth/components/login-view";
import { useAuthFlow } from "../features/auth/use-auth-flow";
import { dropAccountPreference } from "../lib/preferences";

export default function Home() {
  const flow = useAuthFlow();
  useEffect(dropAccountPreference, []);

  if (flow.view === "access-confirmed") {
    return <AccessConfirmedView flow={flow} />;
  }
  if (flow.view === "login") {
    return <LoginView flow={flow} />;
  }
  return <AccessRequestView flow={flow} />;
}
