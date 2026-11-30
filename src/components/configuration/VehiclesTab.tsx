import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useLanguageStore, t, apiClient, keys, QueryBoundary, isApiError } from "@/lib/shared";
import { fetchAllPages } from "@/hooks/useCursorPagination";
import type { components } from "@/lib/shared/api/schema.d";
import { Button } from "@/components/ui/Button";
import { DataTable, Column } from "@/components/ui/DataTable";
import { Drawer } from "@/components/ui/Drawer";
import { Modal } from "@/components/ui/Modal";
import { MultiSelectFilter } from "@/components/ui/MultiSelectFilter";
import { Input } from "@/components/ui/Input";
import { TabSearch } from "@/components/ui/TabSearch";
import { matchesCompact, matchesWords } from "@/lib/search";
import { FormField } from "@/components/ui/FormField";
import { SearchableSelect } from "@/components/ui/SearchableSelect";
import { Badge } from "@/components/ui/Badge";
import { HealthStrip } from "@/components/configuration/HealthStrip";
import { useToastStore } from "@/stores/toastStore";
import { splitAirportCodes } from "@/lib/airportCodes";

type ApiVehicle = components["schemas"]["Vehicle"];
type PatchedVehicle = components["schemas"]["PatchedVehicle"];
// airport_code is served by the API but missing from the generated Vendor schema (stale since the
// city -> airport_code rename).
type ApiVendor = components["schemas"]["Vendor"] & { airport_code?: string | null };
type ApiVehicleType = components["schemas"]["VehicleType"];
type ApiVehicleName = components["schemas"]["VehicleName"];

interface VehicleWriteInput {
  vendor: string;
  vehicle_type: string;
  // The specific make/model, drawn from vehicle_type's own VehicleName catalog — optional,
  // and cleared whenever vehicle_type changes since a name from the old type would no longer
  // be valid for the new one (the backend enforces this too).
  vehicle_name?: string;
  plate: string;
  traccar_device_id?: string;
  // The tracker's own hardware identifier — separate from traccar_device_id (Traccar's own id,
  // only assigned once the device is registered there). Used by pair_traccar_devices to match
  // Traccar's uniqueId; settable here too for a one-off manual entry.
  imei?: string;
  // Phone number of the SIM inside the GPS tracker + the tracker's make. The backend texts the
  // setup SMS to this SIM on its own in the background (tracking.provision_trackers) — there is
  // no manual send step anywhere in the portal.
  tracker_sim?: string | null;
  tracker_model?: TrackerModel;
  // Only meaningful (and only shown) when the vendor operates at more than one airport.
  airport_code?: string;
  is_active?: boolean;
}

type TrackerModel = "concox_gt06" | "coban_tk103" | "teltonika_fmb";

// Same values as the backend's Vehicle.TrackerModel.
const TRACKER_MODEL_OPTIONS: { value: TrackerModel; label: string }[] = [
  { value: "concox_gt06", label: "Concox / GT06" },
  { value: "coban_tk103", label: "Coban / TK103" },
  { value: "teltonika_fmb", label: "Teltonika FMB" },
];

// Read-only setup progress the backend reports for a vehicle (not in the generated schema yet).
interface TrackerSetupInfo {
  tracker_setup_sent_at?: string | null;
  tracker_setup_attempts?: number;
  tracker_connected_at?: string | null;
}

function trackerSetupText(info: TrackerSetupInfo | null, hasSim: boolean): string {
  if (!hasSim) return "";
  if (info?.tracker_connected_at) {
    return `Connected — the tracker is reporting its location (since ${new Date(info.tracker_connected_at).toLocaleString()}).`;
  }
  if (info?.tracker_setup_sent_at) {
    const tries = info.tracker_setup_attempts ?? 1;
    return `Setup SMS sent ${new Date(info.tracker_setup_sent_at).toLocaleString()} (${tries} ${tries === 1 ? "try" : "tries"}). Waiting for the tracker to report.`;
  }
  return "The setup SMS will be sent automatically within a couple of minutes of saving.";
}

interface VehiclesTabProps {
  searchQuery?: string;
}

export const VehiclesTab: React.FC<VehiclesTabProps> = ({ searchQuery = "" }) => {
  const language = useLanguageStore((s) => s.language);
  const addToast = useToastStore((s) => s.addToast);
  const queryClient = useQueryClient();

  // Vendor / vehicle-type ids to narrow the fleet to. Empty = no filter (show everything).
  const [vendorFilter, setVendorFilter] = useState<string[]>([]);
  const [vehicleTypeFilter, setVehicleTypeFilter] = useState<string[]>([]);
  // This tab's own search: by registration (plate) only. Spaces and dashes are ignored.
  const [plateSearch, setPlateSearch] = useState("");

  const { data: vehiclesData, isLoading, error } = useQuery({
    // The filters are part of the key, so each combination is cached separately and switching
    // back to a previous selection is instant.
    queryKey: keys.fleet.vehicles.list({
      vendor_in: vendorFilter.join(","),
      vehicle_type_in: vehicleTypeFilter.join(","),
    }),
    queryFn: async () => {
      // Filtered server-side via ?vendor_in=<id>,<id>&vehicle_type_in=<id>,<id> rather than in
      // the browser: the list is cursor-paginated, so filtering the current page would only
      // ever search the first 25 rows and silently miss the rest.
      const params = new URLSearchParams();
      if (vendorFilter.length) params.set("vendor_in", vendorFilter.join(","));
      if (vehicleTypeFilter.length) params.set("vehicle_type_in", vehicleTypeFilter.join(","));
      const qs = params.toString() ? `?${params.toString()}` : "";
      // Follow every cursor page so all vehicles load — not just the first 25.
      return { results: await fetchAllPages<ApiVehicle>(`/api/v1/fleet/vehicles/${qs}`) };
    },
    // Always load current rows: a row edited/deactivated in another tab (or before a data change)
    // would otherwise linger and 404 on edit/deactivate with "resource does not exist".
    refetchOnMount: "always",
  });

  // A vehicle can vanish between the list render and the action (deleted in another tab / session).
  // Rather than dead-end on the backend's 404, refresh the list and say so plainly.
  const isMissing = (err: unknown) => isApiError(err) && err.status === 404;
  const refreshVehicles = () =>
    void queryClient.invalidateQueries({ queryKey: keys.fleet.vehicles.list() });

  // Reference data for the create/edit form dropdowns. Agency admins may file a vehicle
  // under any vendor, so we list all vendors and vehicle types.
  const { data: vendorsData } = useQuery({
    queryKey: keys.config.vendors.list(),
    queryFn: async () => {
      // All vendors — the filter dropdown must list every vendor, not the first 25.
      return { results: await fetchAllPages<ApiVendor>("/api/v1/config/vendors/") };
    },
  });
  const { data: vtData } = useQuery({
    queryKey: keys.config.vehicleTypes.list(),
    queryFn: async () => {
      // Same reasoning as the vendors fetch above: cursor-paginated at 25/page, and the
      // catalogue is now well past that — a single-page fetch would drop most types from
      // this dropdown (silently, since the request itself still succeeds).
      return { results: await fetchAllPages<ApiVehicleType>("/api/v1/config/vehicle-types/") };
    },
  });
  const { data: vnData } = useQuery({
    queryKey: keys.config.vehicleNames.list(),
    queryFn: async () => {
      return { results: await fetchAllPages<ApiVehicleName>("/api/v1/config/vehicle-names/") };
    },
  });
  const vendors = (vendorsData?.results ?? []) as ApiVendor[];
  const vehicleTypes = (vtData?.results ?? []) as ApiVehicleType[];
  const vehicleNames = (vnData?.results ?? []) as ApiVehicleName[];

  const vendorFilterOptions = vendors.map((v) => ({ value: v.id, label: v.name }));
  const vehicleTypeFilterOptions = vehicleTypes.map((vt) => ({ value: vt.id, label: vt.name }));

  const allVehicles: ApiVehicle[] = (vehiclesData as { results?: ApiVehicle[] } | undefined)?.results ?? (vehiclesData as ApiVehicle[] | undefined) ?? [];

  const bySearchBox = searchQuery.trim()
    ? allVehicles.filter(
        (v) =>
          v.plate.toLowerCase().includes(searchQuery.toLowerCase()) ||
          v.vendor_name?.toLowerCase().includes(searchQuery.toLowerCase()) ||
          v.vehicle_type_name?.toLowerCase().includes(searchQuery.toLowerCase())
      )
    : allVehicles;
  const vehicles = plateSearch.trim()
    ? bySearchBox.filter((v) => matchesCompact(v.plate, plateSearch))
    : bySearchBox;

  const createMutation = useMutation({
    mutationFn: async (input: VehicleWriteInput) => {
      const { data: res, error: err } = await apiClient.POST("/v1/fleet/vehicles", { body: input as unknown as ApiVehicle });
      if (err) throw err;
      return res;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.fleet.vehicles.list() });
      addToast("Vehicle created", "success");
      setDrawerOpen(false);
    },
    onError: (err: unknown) => {
      addToast(err instanceof Error ? err.message : "Failed to create vehicle", "error");
    },
  });

  const updateMutation = useMutation({
    mutationFn: async ({ id, input }: { id: string; input: VehicleWriteInput }) => {
      const { data: res, error: err } = await apiClient.PATCH("/v1/fleet/vehicles/{id}", {
        params: { path: { id } },
        body: input as unknown as PatchedVehicle,
      });
      if (err) throw err;
      return res;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.fleet.vehicles.list() });
      addToast("Vehicle updated", "success");
      setDrawerOpen(false);
    },
    onError: (err: unknown) => {
      if (isMissing(err)) {
        refreshVehicles();
        setDrawerOpen(false);
        addToast("This vehicle no longer exists — the list has been refreshed.", "error");
        return;
      }
      addToast(isApiError(err) ? err.message : err instanceof Error ? err.message : "Failed to update vehicle", "error");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error: err } = await apiClient.DELETE("/v1/fleet/vehicles/{id}", { params: { path: { id } } });
      if (err) throw err;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.fleet.vehicles.list() });
      addToast("Vehicle deactivated", "success");
      setConfirmTarget(null);
    },
    onError: (err: unknown) => {
      setConfirmTarget(null);
      if (isMissing(err)) {
        refreshVehicles();
        addToast("This vehicle no longer exists — the list has been refreshed.", "error");
        return;
      }
      addToast(isApiError(err) ? err.message : err instanceof Error ? err.message : "Failed to deactivate vehicle", "error");
    },
  });

  // Deactivation asks for confirmation first (it removes the vehicle from the fleet).
  const [confirmTarget, setConfirmTarget] = useState<{ id: string; label: string } | null>(null);

  const emptyForm: VehicleWriteInput = { vendor: "", vehicle_type: "", vehicle_name: "", plate: "", traccar_device_id: "", imei: "", tracker_sim: "", tracker_model: "concox_gt06", airport_code: "", is_active: true };
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formData, setFormData] = useState<VehicleWriteInput>(emptyForm);
  const [trackerSetup, setTrackerSetup] = useState<TrackerSetupInfo | null>(null);

  const openCreate = () => {
    setEditingId(null);
    setFormData(emptyForm);
    setTrackerSetup(null);
    setDrawerOpen(true);
  };

  const openEdit = (vehicle: ApiVehicle) => {
    setEditingId(vehicle.id);
    const vehicleImei = (vehicle as { imei?: string }).imei;
    const tracker = vehicle as {
      tracker_sim?: string | null;
      tracker_model?: TrackerModel;
    } & TrackerSetupInfo;
    setTrackerSetup(tracker);
    setFormData({
      vendor: vehicle.vendor,
      vehicle_type: vehicle.vehicle_type,
      vehicle_name: vehicle.vehicle_name ?? "",
      plate: vehicle.plate,
      traccar_device_id: vehicle.traccar_device_id ?? "",
      imei: vehicleImei ?? "",
      tracker_sim: tracker.tracker_sim ?? "",
      tracker_model: tracker.tracker_model ?? "concox_gt06",
      airport_code: vehicle.airport_code ?? "",
      is_active: vehicle.is_active,
    });
    setDrawerOpen(true);
  };

  const selectedVendor = vendors.find((v) => v.id === formData.vendor);
  const vendorAirportCodes = splitAirportCodes(selectedVendor?.airport_code);
  const showAirport = vendorAirportCodes.length > 1;
  const airportOptions = vendorAirportCodes.map((c) => ({ value: c, label: c }));

  const handleSave = () => {
    if (!formData.vendor || !formData.vehicle_type || !formData.plate.trim()) {
      addToast("Vendor, vehicle type and registration are required", "error");
      return;
    }
    if (showAirport && !formData.airport_code) {
      addToast("Select the airport this vehicle operates from", "error");
      return;
    }
    const input: VehicleWriteInput = {
      vendor: formData.vendor,
      vehicle_type: formData.vehicle_type,
      vehicle_name: formData.vehicle_name || undefined,
      plate: formData.plate.trim(),
      traccar_device_id: formData.traccar_device_id?.trim() || undefined,
      imei: formData.imei?.trim() || undefined,
      // null clears it (no tracker SIM); the backend stops texting this vehicle.
      tracker_sim: formData.tracker_sim?.trim() || null,
      tracker_model: formData.tracker_model,
      airport_code: showAirport ? formData.airport_code : "",
      is_active: formData.is_active,
    };
    if (editingId) {
      updateMutation.mutate({ id: editingId, input });
    } else {
      createMutation.mutate(input);
    }
  };

  // Only names belonging to the currently-selected vehicle_type — the backend rejects any
  // other combination (Vehicle.clean()), so the dropdown never offers an invalid pairing.
  const vehicleNamesForType = vehicleNames.filter((n) => n.vehicle_type === formData.vehicle_type);
  const vehicleNameOptions = [
    { value: "", label: formData.vehicle_type ? "None" : "Select a vehicle type first…" },
    ...vehicleNamesForType.map((n) => ({ value: n.id, label: n.name })),
  ];

  const vendorOptions = [
    { value: "", label: "Select vendor…" },
    ...vendors.map((v) => ({ value: v.id, label: v.name })),
  ];
  const vehicleTypeOptions = [
    { value: "", label: "Select type…" },
    ...vehicleTypes.map((vt) => ({ value: vt.id, label: vt.name })),
  ];

  const columns: Column[] = [
    { key: "plate", header: t("registration", language), sortable: true },
    {
      key: "vehicle_type_name",
      header: t("type", language),
      sortable: true,
      render: (val, row): React.ReactNode => {
        const name = (val as string) || t("dash", language);
        const vt = vehicleTypes.find((v) => v.id === (row as Record<string, unknown>).vehicle_type);
        return vt && typeof vt.luggage_capacity === "number"
          ? `${name} · ${vt.luggage_capacity} bag${vt.luggage_capacity === 1 ? "" : "s"}`
          : name;
      },
    },
    {
      key: "vehicle_name_display",
      header: "Model",
      sortable: true,
      render: (val): React.ReactNode => (val as string) || t("dash", language),
    },
    {
      key: "vendor_name",
      header: "Vendor",
      sortable: true,
      render: (val): React.ReactNode => (val as string) || t("dash", language),
    },
    {
      key: "airport_code",
      header: "Airport",
      render: (val, row): React.ReactNode => {
        if (val) return val as string;
        const owner = vendors.find((v) => v.id === (row as Record<string, unknown>).vendor);
        return splitAirportCodes(owner?.airport_code).join(", ") || t("dash", language);
      },
    },
    {
      key: "is_active",
      header: t("status", language),
      // `status` isn't in the generated schema yet — hand-typed to match
      // apps.fleet.api.serializers.VehicleSerializer's operational status field, distinct
      // from is_active (whether the vehicle is in the fleet roster at all).
      render: (val, row): React.ReactNode => {
        const opStatus = (row as unknown as { status?: string }).status;
        if (opStatus === "breakdown") return <Badge variant="red">Breakdown</Badge>;
        return <Badge variant={val ? "green" : "red"}>{val ? t("active", language) : t("inactive", language)}</Badge>;
      },
    },
    {
      key: "actions",
      header: "Actions",
      render: (_, row): React.ReactNode => {
        const vehicle = row as unknown as ApiVehicle;
        return (
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="ghost"
              className="hover:bg-brand-wine/10! hover:text-brand-wine!"
              onClick={() => openEdit(vehicle)}
            >
              {t("edit", language)}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="hover:bg-danger/10! hover:text-danger!"
              onClick={() => setConfirmTarget({ id: vehicle.id, label: vehicle.plate })}
            >
              {t("deactivate", language)}
            </Button>
          </div>
        );
      },
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h3 className="font-semibold text-ops-sidebar">
          {t("vehicles", language)} ({vehicles.length})
        </h3>
        <div className="flex items-center gap-2">
          <Button onClick={openCreate} variant="primary" size="sm">
            New Vehicle
          </Button>
        </div>
      </div>

      <HealthStrip expiredCount={0} expiringCount={0} />

      {/* Search by registration, and/or narrow the fleet to one or more vendors and/or vehicle
          types. The two filters run server-side (?vendor_in=/?vehicle_type_in=); the plate search
          runs over every vehicle loaded (all pages), ignoring spaces and dashes. */}
      <div className="flex flex-wrap items-start gap-3">
        <TabSearch
          value={plateSearch}
          onChange={setPlateSearch}
          placeholder="Search by registration, e.g. KA01AB1234"
          label="Search vehicles by registration number"
          resultNote={`${vehicles.length} of ${allVehicles.length} vehicles`}
        />
        <div className="w-72">
          <MultiSelectFilter
            options={vendorFilterOptions}
            selected={vendorFilter}
            onChange={setVendorFilter}
            placeholder="All vendors"
            searchPlaceholder="Search vendors…"
          />
        </div>
        <div className="w-72">
          <MultiSelectFilter
            options={vehicleTypeFilterOptions}
            selected={vehicleTypeFilter}
            onChange={setVehicleTypeFilter}
            placeholder="All vehicle types"
            searchPlaceholder="Search vehicle types…"
          />
        </div>
      </div>

      <QueryBoundary isLoading={isLoading} error={error} isEmpty={vehicles.length === 0} emptyFallback={<p className="text-sm text-text-secondary py-4">{t("noVehicles", language)}</p>}>
        <DataTable
          columns={columns}
          data={vehicles as unknown as Record<string, unknown>[]}
          pageSize={10}
          emptyMessage={t("noVehicles", language)}
        />
      </QueryBoundary>

      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title={editingId ? "Edit Vehicle" : "New Vehicle"}
        width="md"
      >
        <div className="space-y-4">
          <FormField label="Vendor" required>
            <SearchableSelect
              options={vendorOptions.filter((o) => o.value)}
              value={formData.vendor}
              onChange={(val) => setFormData({ ...formData, vendor: val, airport_code: "" })}
              placeholder="Search vendor…"
            />
          </FormField>

          {showAirport && (
            <FormField label="Airport" required>
              <SearchableSelect
                options={airportOptions}
                value={formData.airport_code ?? ""}
                onChange={(val) => setFormData({ ...formData, airport_code: val })}
                placeholder="Select airport…"
              />
              <p className="text-xs text-text-secondary mt-1">
                This vendor operates at several airports — pick where this vehicle works from.
              </p>
            </FormField>
          )}

          <FormField label="Vehicle Type" required>
            <SearchableSelect
              options={vehicleTypeOptions.filter((o) => o.value)}
              value={formData.vehicle_type}
              onChange={(val) =>
                // A name from the previous type would no longer be valid for the new one
                // (the backend enforces the pairing), so clear it along with the type.
                setFormData({ ...formData, vehicle_type: val, vehicle_name: "" })
              }
              placeholder="Search vehicle type…"
            />
          </FormField>

          <FormField label="Vehicle Name (Model)">
            <SearchableSelect
              options={vehicleNameOptions.filter((o) => o.value)}
              value={formData.vehicle_name ?? ""}
              onChange={(val) => setFormData({ ...formData, vehicle_name: val })}
              disabled={!formData.vehicle_type}
              placeholder={formData.vehicle_type ? "Search model…" : "Select a vehicle type first…"}
              clearable
            />
          </FormField>

          <FormField label={t("registration", language)} required>
            <Input
              value={formData.plate}
              onChange={(e) => setFormData({ ...formData, plate: e.target.value })}
              placeholder="e.g., KA01AB1234"
            />
          </FormField>

          <FormField label="GPS Tracker IMEI">
            <Input
              value={formData.imei ?? ""}
              onChange={(e) => setFormData({ ...formData, imei: e.target.value })}
              placeholder="Optional — e.g. 865000112233945"
              inputMode="numeric"
            />
            <p className="text-xs text-text-secondary mt-1">
              The physical tracker&apos;s own hardware id, printed on the device. Set this once at
              install time — it never changes, even if the tracker is later moved to a different
              vehicle.
            </p>
          </FormField>

          <FormField label="GPS Tracker SIM Number">
            <Input
              value={formData.tracker_sim ?? ""}
              onChange={(e) => setFormData({ ...formData, tracker_sim: e.target.value })}
              placeholder="Optional — e.g. +919876543210"
              inputMode="tel"
            />
            <p className="text-xs text-text-secondary mt-1">
              The phone number of the SIM card inside the GPS tracker (not the driver&apos;s
              phone). Once saved, RIDE automatically texts the tracker its setup message so it
              starts sending this car&apos;s live location — nothing else to do.
            </p>
            {trackerSetupText(trackerSetup, !!formData.tracker_sim?.trim()) && (
              <p
                className={`text-xs mt-1 font-medium ${
                  trackerSetup?.tracker_connected_at ? "text-green-700" : "text-amber-700"
                }`}
              >
                {trackerSetupText(trackerSetup, !!formData.tracker_sim?.trim())}
              </p>
            )}
          </FormField>

          <FormField label="GPS Tracker Model">
            <SearchableSelect
              options={TRACKER_MODEL_OPTIONS}
              value={formData.tracker_model ?? "concox_gt06"}
              onChange={(val) => setFormData({ ...formData, tracker_model: (val || "concox_gt06") as TrackerModel })}
              placeholder="Select tracker make…"
            />
            <p className="text-xs text-text-secondary mt-1">
              The make printed on the tracker. Each make understands a different setup message.
            </p>
          </FormField>

          <FormField label="Traccar Device ID">
            <Input
              value={formData.traccar_device_id ?? ""}
              onChange={(e) => setFormData({ ...formData, traccar_device_id: e.target.value })}
              placeholder="Optional — e.g. 1"
              inputMode="numeric"
            />
            <p className="text-xs text-text-secondary mt-1">
              Traccar&apos;s <strong>numeric device id</strong> (the <code>id</code> column in
              Traccar → Devices) — not the IMEI or plate. GPS only reaches this vehicle when this
              matches. Filled in automatically once the IMEI above is set (RIDE registers the
              tracker in Traccar in the background); only edit this if you know the exact number.
            </p>
          </FormField>

          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="vehicle-active"
              checked={formData.is_active ?? true}
              onChange={(e) => setFormData({ ...formData, is_active: e.target.checked })}
              className="w-4 h-4"
            />
            <label htmlFor="vehicle-active" className="text-sm text-ops-sidebar">
              Active
            </label>
          </div>

          <div className="flex gap-2 pt-4">
            <Button
              onClick={handleSave}
              variant="primary"
              disabled={createMutation.isPending || updateMutation.isPending}
            >
              {editingId ? "Update" : "Create"}
            </Button>
            <Button onClick={() => setDrawerOpen(false)} variant="secondary">
              Cancel
            </Button>
          </div>
        </div>
      </Drawer>

      <Modal
        open={confirmTarget !== null}
        onClose={() => setConfirmTarget(null)}
        title="Deactivate vehicle"
      >
        <p className="text-sm text-text-secondary">
          Deactivate{" "}
          <span className="font-medium text-text-primary">{confirmTarget?.label}</span>? It will be
          removed from the fleet.
        </p>
        <div className="flex justify-end gap-2 mt-5">
          <Button variant="secondary" onClick={() => setConfirmTarget(null)}>
            Cancel
          </Button>
          <Button
            variant="danger"
            disabled={deleteMutation.isPending}
            onClick={() => confirmTarget && deleteMutation.mutate(confirmTarget.id)}
          >
            {deleteMutation.isPending ? "Deactivating…" : "Deactivate"}
          </Button>
        </div>
      </Modal>
    </div>
  );
};

VehiclesTab.displayName = "VehiclesTab";
