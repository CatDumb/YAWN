"use client";

import { useSearchParams } from "next/navigation";
import { Suspense } from "react";

import { AppPage } from "@/features/app-shell/app-page";
import { SeatPicker } from "@/features/seating/seat-picker";

function SeatPickerForQuery() {
  const date = useSearchParams().get("date");
  return <SeatPicker initialDate={date} key={date} />;
}

export default function SeatsPage() {
  return (
    <AppPage>
      <Suspense fallback={<div className="skeleton h-96 w-full" />}>
        <SeatPickerForQuery />
      </Suspense>
    </AppPage>
  );
}
