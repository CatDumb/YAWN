"use client";

import { useState, type ReactNode } from "react";

import { apiUrl } from "../../lib/api";
import { formatMessage, messagesFor } from "../../lib/i18n";
import type { FloorPlan } from "./api";

type Props = {
  children: ReactNode;
  floorName: string;
  onPlace?: (x: string, y: string) => void;
  plan: FloorPlan | null;
};

/** Positions its children by percent. Wider than a phone, so it scrolls inside its own box. */
export function PlanCanvas({ children, floorName, onPlace, plan }: Props) {
  const copy = messagesFor().seating;
  const [failedPath, setFailedPath] = useState<string | null>(null);
  const failed = plan !== null && failedPath === plan.path;

  function place(event: React.MouseEvent<HTMLDivElement>) {
    if (!onPlace || (event.target as Element).closest("button")) return;
    const box = event.currentTarget.getBoundingClientRect();
    const percent = (offset: number, size: number) =>
      Math.min(100, Math.max(0, (offset / size) * 100)).toFixed(2);
    onPlace(
      percent(event.clientX - box.left, box.width),
      percent(event.clientY - box.top, box.height),
    );
  }

  return (
    <div className="space-y-2">
      {failed ? (
        <p className="text-warning-content bg-warning rounded-box p-2 text-sm">
          {copy.planFailed}
        </p>
      ) : null}
      <div
        aria-label={formatMessage(copy.mapLabel, { floor: floorName })}
        className="border-base-300 bg-base-200 rounded-box overflow-x-auto border"
        role="group"
      >
        {/* The padding keeps seats on the very edge fully visible. */}
        <div className="min-w-176 p-8">
          <div
            className={`bg-base-300 relative w-full ${onPlace ? "cursor-crosshair" : ""}`}
            data-testid="plan-surface"
            onClick={place}
            style={{
              aspectRatio: plan ? `${plan.width} / ${plan.height}` : "3 / 2",
            }}
          >
            {plan && !failed ? (
              // The Next.js optimizer has no session cookie, so the browser loads this itself.
              // eslint-disable-next-line @next/next/no-img-element
              <img
                alt={formatMessage(copy.planAlt, { floor: floorName })}
                className="absolute inset-0 h-full w-full"
                draggable={false}
                onError={() => setFailedPath(plan.path)}
                src={apiUrl(plan.path)}
              />
            ) : null}
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}
