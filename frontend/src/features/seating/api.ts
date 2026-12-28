import { apiFetch } from "../../lib/api";
import { apiErrorFromResponse } from "../../lib/errors";

export type FloorPlan = { path: string; width: number; height: number };

export type MapSeat = {
  id: number;
  label: string;
  x: string;
  y: string;
  is_mine: boolean;
  is_taken: boolean;
  occupant_name: string;
};

type OwnBooking = {
  id: number;
  date: string;
  seat_id: number;
  seat_label: string;
  floor_id: number;
  floor_name: string;
};

type FloorOption = { id: number; name: string; base_location: string };

export type SeatMap = {
  date: string;
  first_date: string;
  last_date: string;
  is_past: boolean;
  ineligible_reasons: string[];
  floors: FloorOption[];
  floor: (FloorOption & { plan: FloorPlan | null }) | null;
  seats: MapSeat[];
  my_booking: OwnBooking | null;
};

export type EditorSeat = {
  id: number;
  label: string;
  x: string;
  y: string;
  is_active: boolean;
  version: number;
  upcoming_bookings: number;
};

export type EditorFloor = {
  id: number;
  name: string;
  base_location: string;
  base_location_id: number;
  sort_order: number;
  is_active: boolean;
  version: number;
  upcoming_bookings: number;
  plan: FloorPlan | null;
  seats: EditorSeat[];
};

export type SeatingEditor = {
  base_locations: { id: number; name: string }[];
  floors: EditorFloor[];
};

type Retirable = {
  is_active: boolean;
  version: number;
  expected_releases?: number;
};
export type FloorValues = {
  name: string;
  base_location_id: number;
  sort_order: number;
};
export type SeatValues = { label: string; x: string; y: string };

async function read<T>(response: Response, fallback: string): Promise<T> {
  if (!response.ok) throw await apiErrorFromResponse(response, fallback);
  return response.json() as Promise<T>;
}

export async function getSeatMap(
  date: string | null,
  floorId: number | null,
  fallback: string,
  signal: AbortSignal,
) {
  const query = new URLSearchParams();
  if (date) query.set("date", date);
  if (floorId) query.set("floor", String(floorId));
  return read<SeatMap>(
    await apiFetch(`/api/v1/seating/map/?${query}`, { signal }),
    fallback,
  );
}

export async function getOwnBooking(
  date: string,
  fallback: string,
  signal: AbortSignal,
) {
  const body = await read<{ booking: OwnBooking | null }>(
    await apiFetch(`/api/v1/seating/bookings/?date=${date}`, { signal }),
    fallback,
  );
  return body.booking;
}

/** Both a success and a lost race return the current map. */
export async function bookSeat(seatId: number, date: string, fallback: string) {
  const response = await apiFetch("/api/v1/seating/bookings/", {
    method: "POST",
    body: JSON.stringify({ seat_id: seatId, date }),
  });
  if (response.status === 409) {
    const body = (await response.json()) as { map: SeatMap };
    return { conflict: true, map: body.map };
  }
  return { conflict: false, map: await read<SeatMap>(response, fallback) };
}

async function check(response: Response, fallback: string) {
  if (!response.ok) throw await apiErrorFromResponse(response, fallback);
}

export async function releaseSeat(bookingId: number, fallback: string) {
  await check(
    await apiFetch(`/api/v1/seating/bookings/${bookingId}/`, {
      method: "DELETE",
    }),
    fallback,
  );
}

export async function getSeatingEditor(fallback: string, signal?: AbortSignal) {
  return read<SeatingEditor>(
    await apiFetch("/api/v1/seating/editor/", { signal }),
    fallback,
  );
}

export async function createFloor(values: FloorValues, fallback: string) {
  return read<{ id: number }>(
    await apiFetch("/api/v1/seating/floors/", {
      method: "POST",
      body: JSON.stringify(values),
    }),
    fallback,
  );
}

export async function updateFloor(
  id: number,
  values: FloorValues & Retirable,
  fallback: string,
) {
  await check(
    await apiFetch(`/api/v1/seating/floors/${id}/`, {
      method: "PUT",
      body: JSON.stringify(values),
    }),
    fallback,
  );
}

export async function createSeat(
  floorId: number,
  values: SeatValues,
  fallback: string,
) {
  await check(
    await apiFetch(`/api/v1/seating/floors/${floorId}/seats/`, {
      method: "POST",
      body: JSON.stringify(values),
    }),
    fallback,
  );
}

export async function updateSeat(
  id: number,
  values: SeatValues & Retirable,
  fallback: string,
) {
  await check(
    await apiFetch(`/api/v1/seating/seats/${id}/`, {
      method: "PUT",
      body: JSON.stringify(values),
    }),
    fallback,
  );
}

export async function uploadPlan(
  floor: EditorFloor,
  image: File,
  fallback: string,
) {
  const body = new FormData();
  body.set("image", image);
  body.set("version", String(floor.version));
  await check(
    await apiFetch(`/api/v1/seating/floors/${floor.id}/plan/`, {
      method: "PUT",
      body,
    }),
    fallback,
  );
}

export async function removePlan(floor: EditorFloor, fallback: string) {
  await check(
    await apiFetch(
      `/api/v1/seating/floors/${floor.id}/plan/?version=${floor.version}`,
      { method: "DELETE" },
    ),
    fallback,
  );
}
