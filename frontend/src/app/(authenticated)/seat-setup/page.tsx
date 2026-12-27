"use client";

import { AppPage } from "@/features/app-shell/app-page";
import { FloorEditor } from "@/features/seating/floor-editor";

export default function SeatSetupPage() {
  return (
    <AppPage>
      <FloorEditor />
    </AppPage>
  );
}
