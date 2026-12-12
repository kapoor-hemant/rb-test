import type { Flight } from "../shared/types.ts";
import { aircraft } from "../shared/fleet.ts";
import { utcDeparture } from "./flightBoardUtils.ts";

export interface EditingFlight {
  id: string;
  version: number;
  newDeparture: string;
}

interface FlightTableProps {
  flights: Flight[];
  editing: EditingFlight | null;
  reschedulePendingIds: Set<string>;
  cancelPendingIds: Set<string>;
  onStartEditing: (flight: Flight) => void;
  onEditingDepartureChange: (value: string) => void;
  onSave: (flight: Flight) => void;
  onCancel: (flight: Flight) => void;
}

export function FlightTable({
  flights,
  editing,
  reschedulePendingIds,
  cancelPendingIds,
  onStartEditing,
  onEditingDepartureChange,
  onSave,
  onCancel,
}: FlightTableProps) {
  return (
    <table aria-label="Flights">
      <thead>
        <tr>
          <th>Registration</th>
          <th>From</th>
          <th>To</th>
          <th>Departure (UTC)</th>
          <th>Status</th>
          <th>Actions</th>
        </tr>
      </thead>
      <tbody>
        {flights.map((flight) => {
          const registration =
            aircraft.find((item) => item.id === flight.aircraftId)?.registration ??
            flight.aircraftId;
          const mutationPending =
            reschedulePendingIds.has(flight.id) ||
            cancelPendingIds.has(flight.id);
          return (
            <tr key={flight.id}>
              <td>{registration}</td>
              <td>{flight.originId}</td>
              <td>{flight.destinationId}</td>
              <td>{utcDeparture(flight.departsAt)}</td>
              <td>
                <span className={`status status-${flight.status}`}>
                  {flight.status === "scheduled" ? "Scheduled" : "Cancelled"}
                </span>
              </td>
              <td>
                {flight.status === "scheduled" ? (
                  <div className="flight-actions">
                    <button
                      type="button"
                      disabled={mutationPending}
                      onClick={() => onStartEditing(flight)}
                    >
                      Reschedule
                    </button>
                    <button
                      type="button"
                      disabled={mutationPending}
                      onClick={() => onCancel(flight)}
                    >
                      {cancelPendingIds.has(flight.id)
                        ? "Cancelling..."
                        : "Cancel flight"}
                    </button>
                    {editing?.id === flight.id ? (
                      <>
                        <label>
                          New departure (UTC)
                          <input
                            type="datetime-local"
                            value={editing.newDeparture}
                            disabled={reschedulePendingIds.has(flight.id)}
                            onChange={(event) =>
                              onEditingDepartureChange(event.target.value)
                            }
                          />
                        </label>
                        <button
                          type="button"
                          disabled={reschedulePendingIds.has(flight.id)}
                          onClick={() => onSave(flight)}
                        >
                          {reschedulePendingIds.has(flight.id)
                            ? "Saving..."
                            : "Save"}
                        </button>
                      </>
                    ) : null}
                  </div>
                ) : null}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
