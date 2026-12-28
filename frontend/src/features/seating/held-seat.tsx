"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { isAbortError } from "../../lib/errors";
import { formatMessage, messagesFor } from "../../lib/i18n";
import { getOwnBooking } from "./api";

/** One line for the WIO record form. It never affects the record. */
export function HeldSeat({ date }: { date: string }) {
  const copy = messagesFor().seating;
  const [result, setResult] = useState<{ date: string; text: string }>();

  useEffect(() => {
    const controller = new AbortController();
    void getOwnBooking(date, copy.heldSeatFailed, controller.signal)
      .then((booking) =>
        setResult({
          date,
          text: booking
            ? formatMessage(copy.heldSeat, {
                seat: booking.seat_label,
                floor: booking.floor_name,
              })
            : copy.noHeldSeat,
        }),
      )
      .catch((reason: unknown) => {
        if (!isAbortError(reason))
          setResult({ date, text: copy.heldSeatFailed });
      });
    return () => controller.abort();
  }, [copy, date]);

  return (
    <p className="text-base-content/70 text-sm wrap-anywhere">
      {result?.date === date ? result.text : copy.loading}{" "}
      <Link className="link" href={`/seats?date=${date}`}>
        {copy.openSeats}
      </Link>
    </p>
  );
}
