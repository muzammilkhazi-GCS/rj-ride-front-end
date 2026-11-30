/** Just enough of a trip to work out which assets are busy (a TripRequest satisfies it). */
export interface TripLike {
  pickup_at?: string | null;
  vehicles?: readonly { status: string; vehicle?: string | null; driver?: string | null }[];
}

/** A vehicle/driver on a trip that started more than this long ago counts as available again.
 * Mirrors apps.trips.services.AVAILABILITY_AUTO_RELEASE_AFTER (the admin Availability page). */
export const AUTO_RELEASE_AFTER_MS = 60 * 60 * 1000;

// Statuses where the vehicle is actually moving with/to the passenger — the only ones the
// one-hour rule can release (mirrors apps.trips.services._ON_TRIP_STATUSES). SOS / BREAKDOWN /
// ACCIDENT never auto-release, and a booking that hasn't started (ASSIGNED, DRIVER_ACCEPTED) is
// still committed.
const IN_PROGRESS = new Set([
  "EN_ROUTE_PICKUP",
  "AT_PICKUP",
  "PAX_PICKED",
  "IN_TRANSIT",
  "AT_DROP",
  "DELAYED",
]);

// Committed to a trip but not yet delivered. PAX_DROPPED is deliberately absent: once the drop is
// performed the vehicle and driver are free right away.
const COMMITTED = new Set([
  "ASSIGNED",
  "DRIVER_ACCEPTED",
  ...IN_PROGRESS,
  "BREAKDOWN",
  "ACCIDENT",
  "VEHICLE_SWAP",
  "SOS",
]);

export interface FleetBusy {
  /** Vehicle/driver ids genuinely on a trip right now (what the "On trip" badge means). */
  vehicleIds: Set<string>;
  driverIds: Set<string>;
  /** Ids held by an in-progress trip older than the auto-release window, and by nothing else —
   * their stored status may still say ON_TRIP, but they should be shown as available. */
  releasedVehicleIds: Set<string>;
  releasedDriverIds: Set<string>;
}

export function computeFleetBusy(trips: readonly TripLike[], now: number = Date.now()): FleetBusy {
  const vehicleIds = new Set<string>();
  const driverIds = new Set<string>();
  const overranVehicles = new Set<string>();
  const overranDrivers = new Set<string>();

  for (const trip of trips) {
    const started = trip.pickup_at ? new Date(trip.pickup_at).getTime() : NaN;
    const overran = Number.isFinite(started) && now - started >= AUTO_RELEASE_AFTER_MS;
    for (const tv of trip.vehicles ?? []) {
      if (!COMMITTED.has(tv.status)) continue;
      const released = overran && IN_PROGRESS.has(tv.status);
      if (tv.vehicle) (released ? overranVehicles : vehicleIds).add(tv.vehicle);
      if (tv.driver) (released ? overranDrivers : driverIds).add(tv.driver);
    }
  }

  // Held by another, still-live trip as well → stays busy, not released.
  const releasedVehicleIds = new Set([...overranVehicles].filter((id) => !vehicleIds.has(id)));
  const releasedDriverIds = new Set([...overranDrivers].filter((id) => !driverIds.has(id)));
  return { vehicleIds, driverIds, releasedVehicleIds, releasedDriverIds };
}
