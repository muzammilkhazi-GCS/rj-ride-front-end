import React, { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { csrfFetch, isApiError } from "@/lib/shared";
import { fetchAllPages } from "@/hooks/useCursorPagination";
import type { components } from "@/lib/shared/api/schema.d";
import { useToastStore } from "@/stores/toastStore";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { FormField } from "@/components/ui/FormField";
import { SearchableSelect } from "@/components/ui/SearchableSelect";
import { vendorServesAirport } from "@/lib/airportCodes";

// Same stale-schema workaround as VehicleAssignmentModal.tsx — Vendor.airport_code isn't in the
// generated type yet.
type Vendor = components["schemas"]["Vendor"] & { airport_code?: string | null };
type Vehicle = components["schemas"]["Vehicle"];
type Driver = components["schemas"]["Driver"];

interface RitmoManualAllotModalProps {
  tripVehicleId: string;
  vehicleTypeName: string;
  /** apps.trips.models.TripRequest.airport_code — narrows the combined vehicle list to every
   * vendor operating at this airport, same city-matching apps.trips.services.vendors_in_city
   * uses for auto-dispatch. */
  airportCode: string | null;
  paxCount?: number;
  onClose: () => void;
}

/**
 * The RITMO ops module's manual alternative to Accept. Same picker as the Reassign popup
 * (VehicleAssignmentModal): Vendor -> Vehicle -> Driver, with the vendor list narrowed to the
 * trip's airport. Posting vehicle_id + driver_id to /ritmo/manual-allot/ allots the slot and
 * auto-accepts it through to DRIVER_ACCEPTED in one call, exactly like Accept
 * (apps.trips.services.manual_allocate_ritmo_vehicle).
 *
 * Not in the generated OpenAPI schema (a RITMO-module endpoint) — driven with csrfFetch, same
 * as the rest of pages/ritmo.tsx.
 */
export const RitmoManualAllotModal: React.FC<RitmoManualAllotModalProps> = ({
  tripVehicleId,
  vehicleTypeName,
  airportCode,
  paxCount = 0,
  onClose,
}) => {
  const addToast = useToastStore((s) => s.addToast);
  const qc = useQueryClient();
  const [vendorId, setVendorId] = useState("");
  const [vehicleId, setVehicleId] = useState("");
  const [driverId, setDriverId] = useState("");

  const { data: allVendors = [], isLoading: vendorsLoading } = useQuery({
    queryKey: ["ritmo-manual-allot-modal", "vendors"],
    queryFn: () => fetchAllPages<Vendor>("/api/v1/config/vendors/"),
  });
  const { data: vehicles = [], isLoading: vehiclesLoading } = useQuery({
    queryKey: ["ritmo-manual-allot-modal", "vehicles"],
    queryFn: () => fetchAllPages<Vehicle>("/api/v1/fleet/vehicles/"),
  });
  const { data: drivers = [], isLoading: driversLoading } = useQuery({
    queryKey: ["ritmo-manual-allot-modal", "drivers"],
    queryFn: () => fetchAllPages<Driver>("/api/v1/fleet/drivers/"),
  });

  const loading = vendorsLoading || vehiclesLoading || driversLoading;

  // Vendors operating at this airport (Vendor.airport_code is a comma-separated list).
  const vendors = useMemo(() => {
    if (!airportCode) return allVendors;
    return allVendors.filter((v) => vendorServesAirport(v.airport_code, airportCode));
  }, [allVendors, airportCode]);

  // Any vehicle type is offered — only seat capacity gates it (the backend checks that too).
  // A vehicle pinned to one airport only counts there; one pinned to none counts everywhere
  // its vendor operates.
  const vehiclesForVendor = useMemo(() => {
    if (!vendorId) return [];
    const wanted = (airportCode ?? "").trim().toUpperCase();
    return vehicles.filter(
      (v) =>
        v.vendor === vendorId &&
        v.is_active &&
        (!wanted || !v.airport_code || v.airport_code.toUpperCase() === wanted)
    );
  }, [vehicles, vendorId, airportCode]);

  const driversForVendor = useMemo(() => {
    if (!vendorId) return [];
    return drivers.filter((d) => d.vendor === vendorId && d.is_active && d.status === "AVAILABLE");
  }, [drivers, vendorId]);

  // Changing vendor invalidates whatever vehicle/driver was picked under the old one.
  const onVendorChange = (val: string) => {
    setVendorId(val);
    setVehicleId("");
    setDriverId("");
  };

  const submit = useMutation({
    mutationFn: async () => {
      const resp = await csrfFetch(`/api/v1/ritmo/manual-allot/${tripVehicleId}/`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ vendor_id: vendorId, vehicle_id: vehicleId, driver_id: driverId }),
      });
      const body = (await resp.json().catch(() => ({}))) as {
        result?: { vendor_name?: string };
        error?: { message?: string };
      };
      if (!resp.ok) throw new Error(body?.error?.message ?? `Manual allot failed (${resp.status})`);
      return body.result;
    },
    onSuccess: (result) => {
      addToast(`Allotted to ${result?.vendor_name ?? "the selected vendor"} and accepted.`, "success");
      void qc.invalidateQueries({ queryKey: ["ritmo", "requests"] });
      onClose();
    },
    onError: (err: unknown) => {
      addToast(
        isApiError(err) ? err.message : err instanceof Error ? err.message : "Request failed",
        "error"
      );
    },
  });

  const canSubmit = !!vendorId && !!vehicleId && !!driverId;

  return (
    <Modal open onClose={onClose} title="Manually allot vehicle & driver" size="lg">
      <div className="space-y-4">
        <p className="text-xs text-text-secondary">
          Requested car type: <strong>{vehicleTypeName}</strong>.{" "}
          {airportCode
            ? `Only vendors operating at ${airportCode} are offered`
            : "Any vendor's fleet may be picked"}{" "}
          — this hands the whole trip-vehicle to whichever one is picked, not just the car on it.
          The trip is accepted in one step, same as Accept.
        </p>

        <FormField label="Vendor" required>
          <SearchableSelect
            value={vendorId}
            onChange={onVendorChange}
            options={vendors.map((v) => ({ value: v.id, label: v.name }))}
            placeholder={airportCode ? `Search vendor at ${airportCode}…` : "Search vendor…"}
          />
          {airportCode && vendors.length === 0 && !vendorsLoading && (
            <p className="text-xs text-warning mt-1">
              No vendors operate at {airportCode} — add one under Configuration.
            </p>
          )}
        </FormField>

        <FormField label="Vehicle" required>
          <SearchableSelect
            value={vehicleId}
            onChange={setVehicleId}
            options={vehiclesForVendor.map((v) => ({
              value: v.id,
              label: v.vehicle_name_display
                ? `${v.vehicle_name_display} — ${v.plate} (${v.vehicle_type_name})`
                : `${v.plate} — ${v.vehicle_type_name}`,
            }))}
            placeholder={vendorId ? "Search vehicle…" : "Pick a vendor first"}
          />
          {vendorId && vehiclesForVendor.length === 0 && !loading && (
            <p className="text-xs text-warning mt-1">This vendor has no active vehicle.</p>
          )}
        </FormField>

        <FormField label="Driver" required>
          <SearchableSelect
            value={driverId}
            onChange={setDriverId}
            options={driversForVendor.map((d) => ({
              value: d.id,
              label: `${d.name} (${d.phone})`,
            }))}
            placeholder={vendorId ? "Search driver…" : "Pick a vendor first"}
          />
          {vendorId && driversForVendor.length === 0 && !loading && (
            <p className="text-xs text-warning mt-1">This vendor has no available driver.</p>
          )}
        </FormField>

        {paxCount > 0 && (
          <p className="text-xs text-text-tertiary">
            {paxCount} passenger{paxCount !== 1 ? "s" : ""} booked — the chosen vehicle must
            seat at least that many, whatever its type (the backend checks this too).
          </p>
        )}

        <div className="flex gap-2 pt-2">
          <Button
            onClick={() => submit.mutate()}
            variant="primary"
            disabled={!canSubmit || submit.isPending}
          >
            {submit.isPending ? "Allotting…" : "Allot & accept"}
          </Button>
          <Button onClick={onClose} variant="ghost">
            Cancel
          </Button>
        </div>
      </div>
    </Modal>
  );
};

RitmoManualAllotModal.displayName = "RitmoManualAllotModal";
