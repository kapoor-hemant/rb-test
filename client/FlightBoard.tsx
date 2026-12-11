// YOUR CODE: the dispatch board.
import { useEffect, useRef, useState } from 'react';
import { aircraft, airports } from '../shared/fleet.ts';
import { AirportMap } from './AirportMap.tsx';
import type { ErrorBody, Flight } from '../shared/types.ts';

interface HttpAnswer {
    status: number;
    body: Flight | Flight[] | ErrorBody;
}

async function request(
    path: string,
    init?: RequestInit,
): Promise<HttpAnswer> {
    const response = await fetch(path, init);
    const body = await response.json();
    return { status: response.status, body };
}

function isErrorBody(body: HttpAnswer['body']): body is ErrorBody {
    return 'error' in body;
}

function isFlight(body: HttpAnswer['body']): body is Flight {
    return !Array.isArray(body) &&
        !isErrorBody(body) &&
        typeof body.id === 'string';
}

function mergeFlight(flights: Flight[], flight: Flight): Flight[] {
    const found = flights.some((item) => item.id === flight.id);
    return [...(found ? flights.map((item) => item.id === flight.id ? flight : item) : [...flights, flight])]
        .sort((left, right) =>
            left.departsAt.localeCompare(right.departsAt) ||
            left.id.localeCompare(right.id),
        );
}

function utcDeparture(iso: string): string {
    return `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
}

function datetimeLocalAsUtc(value: string): string | null {
    const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.(\d{3}))?$/.exec(value);
    if (!match) return null;
    const [, yearText, monthText, dayText, hourText, minuteText, secondText, millisecondText] = match;
    const year = Number(yearText);
    const month = Number(monthText);
    const day = Number(dayText);
    const hour = Number(hourText);
    const minute = Number(minuteText);
    const second = Number(secondText ?? '0');
    const millisecond = Number(millisecondText ?? '0');
    const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second, millisecond));
    if (
        date.getUTCFullYear() !== year ||
        date.getUTCMonth() !== month - 1 ||
        date.getUTCDate() !== day ||
        date.getUTCHours() !== hour ||
        date.getUTCMinutes() !== minute ||
        date.getUTCSeconds() !== second ||
        date.getUTCMilliseconds() !== millisecond
    ) return null;
    return date.toISOString();
}

export function FlightBoard() {
    const [selectedAirportId, setSelectedAirportId] = useState<string | null>(null);
    const [flights, setFlights] = useState<Flight[]>([]);
    const [problem, setProblem] = useState('');
    const [aircraftId, setAircraftId] = useState(aircraft[0].id);
    const [originId, setOriginId] = useState(airports[0].id);
    const [destinationId, setDestinationId] = useState(airports[1].id);
    const [departure, setDeparture] = useState('');
    const [bookingPending, setBookingPending] = useState(false);
    const keyRef = useRef<string | null>(null);
    const keyBodyRef = useRef<string | null>(null);
    const refreshSequenceRef = useRef(0);
    const mutationRevisionRef = useRef(0);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [editingVersion, setEditingVersion] = useState<number | null>(null);
    const [newDeparture, setNewDeparture] = useState('');

    const refreshFlights = async () => {
        const sequence = ++refreshSequenceRef.current;
        const mutationRevision = mutationRevisionRef.current;
        try {
            const answer = await request('/api/flights');
            if (
                sequence === refreshSequenceRef.current &&
                mutationRevision === mutationRevisionRef.current &&
                answer.status === 200 &&
                Array.isArray(answer.body)
            ) {
                setFlights(answer.body);
                setProblem((current) =>
                    current === 'Could not reach the dispatch server' ? '' : current,
                );
            }
        } catch {
            if (
                sequence === refreshSequenceRef.current &&
                mutationRevision === mutationRevisionRef.current
            ) {
                setProblem('Could not reach the dispatch server');
            }
        }
    };

    useEffect(() => {
        void refreshFlights();
        const polling = window.setInterval(() => void refreshFlights(), 1000);
        let events: EventSource | undefined;
        try {
            events = new EventSource('/api/flights/events');
            events.onmessage = () => void refreshFlights();
            events.onerror = () => void refreshFlights();
        } catch {
            // Polling remains the fallback.
        }
        return () => {
            window.clearInterval(polling);
            events?.close();
        };
    }, []);

    const visibleFlights = selectedAirportId
        ? flights.filter((flight) =>
            flight.originId === selectedAirportId ||
            flight.destinationId === selectedAirportId,
        )
        : flights;

    const showError = (body: ErrorBody) => {
        mutationRevisionRef.current += 1;
        const flight = body.error.flight;
        if (flight) {
            setFlights((current) => mergeFlight(current, flight));
        }
        setProblem(body.error.message);
    };

    const bookFlight = async (event: React.FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (bookingPending) return;

        const departsAt = datetimeLocalAsUtc(departure);
        if (!departsAt) {
            setProblem('Enter a valid departure in UTC');
            return;
        }

        const body = { aircraftId, originId, destinationId, departsAt };
        const bodyKey = JSON.stringify(body);
        if (keyBodyRef.current !== bodyKey) {
            keyRef.current = crypto.randomUUID();
            keyBodyRef.current = bodyKey;
        } else if (!keyRef.current) {
            keyRef.current = crypto.randomUUID();
        }

        setBookingPending(true);
        try {
            const answer = await request('/api/flights', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Idempotency-Key': keyRef.current!,
                },
                body: JSON.stringify(body),
            });
            const returnedFlight = answer.body;
            if (answer.status === 201 && isFlight(returnedFlight)) {
                mutationRevisionRef.current += 1;
                setFlights((current) => mergeFlight(current, returnedFlight));
                setProblem('');
                setDeparture('');
                keyRef.current = null;
                keyBodyRef.current = null;
            } else if (!Array.isArray(answer.body) && isErrorBody(answer.body)) {
                showError(answer.body);
            } else {
                setProblem('The booking could not be completed');
            }
        } catch {
            setProblem('Could not reach the dispatch server');
        } finally {
            setBookingPending(false);
        }
    };

    const reschedule = async (flight: Flight) => {
        if (!newDeparture) {
            setProblem('Enter a valid new departure in UTC');
            return;
        }
        const departsAt = datetimeLocalAsUtc(newDeparture);
        if (!departsAt) {
            setProblem('Enter a valid new departure in UTC');
            return;
        }
        try {
            const answer = await request(`/api/flights/${flight.id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ version: editingVersion ?? flight.version, departsAt }),
            });
            const returnedFlight = answer.body;
            if (answer.status === 200 && isFlight(returnedFlight)) {
                mutationRevisionRef.current += 1;
                setFlights((current) => mergeFlight(current, returnedFlight));
                setProblem('');
                setEditingId(null);
                setEditingVersion(null);
                setNewDeparture('');
            } else if (!Array.isArray(answer.body) && isErrorBody(answer.body)) {
                showError(answer.body);
                if (answer.body.error.code === 'stale_version') {
                    setEditingId(null);
                    setEditingVersion(null);
                    setNewDeparture('');
                }
            } else {
                setProblem('The reschedule could not be completed');
            }
        } catch {
            setProblem('Could not reach the dispatch server');
        }
    };

    const cancelFlight = async (flight: Flight) => {
        try {
            const answer = await request(`/api/flights/${flight.id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ version: flight.version, status: 'cancelled' }),
            });
            const returnedFlight = answer.body;
            if (answer.status === 200 && isFlight(returnedFlight)) {
                mutationRevisionRef.current += 1;
                setFlights((current) => mergeFlight(current, returnedFlight));
                setProblem('');
            } else if (!Array.isArray(answer.body) && isErrorBody(answer.body)) {
                showError(answer.body);
            } else {
                setProblem('The flight could not be cancelled');
            }
        } catch {
            setProblem('Could not reach the dispatch server');
        }
    };

    return (
        <main className="board">
            <h1>Ribbit Dispatch Board</h1>
            <p className="utc-context">All times UTC</p>
            <AirportMap
                airports={airports}
                flights={visibleFlights}
                selectedAirportId={selectedAirportId}
                onSelectAirport={setSelectedAirportId}
            />
            <section>
                {problem ? <div role="alert">{problem}</div> : null}
                <form aria-label="Book a flight" onSubmit={bookFlight}>
                    <fieldset className="booking-fields" disabled={bookingPending}>
                        <label>
                            Aircraft
                            <select
                                value={aircraftId}
                                onChange={(event) => setAircraftId(event.target.value)}
                            >
                                {aircraft.map((item) =>
                                    <option key={item.id} value={item.id}>{item.registration}</option>,
                                )}
                            </select>
                        </label>
                        <label>
                            From
                            <select
                                value={originId}
                                onChange={(event) => setOriginId(event.target.value)}
                            >
                                {airports.map((airport) =>
                                    <option key={airport.id} value={airport.id}>{airport.id}</option>,
                                )}
                            </select>
                        </label>
                        <label>
                            To
                            <select
                                value={destinationId}
                                onChange={(event) => setDestinationId(event.target.value)}
                            >
                                {airports.map((airport) =>
                                    <option key={airport.id} value={airport.id}>{airport.id}</option>,
                                )}
                            </select>
                        </label>
                        <label>
                            Departure (UTC)
                            <input
                                type="datetime-local"
                                value={departure}
                                onChange={(event) => setDeparture(event.target.value)}
                            />
                        </label>
                    </fieldset>
                    <button type="submit" disabled={bookingPending}>Book</button>
                </form>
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
                        {visibleFlights.map((flight) => {
                            const registration = aircraft.find((item) => item.id === flight.aircraftId)?.registration ?? flight.aircraftId;
                            return (
                                <tr key={flight.id}>
                                    <td>{registration}</td>
                                    <td>{flight.originId}</td>
                                    <td>{flight.destinationId}</td>
                                    <td>{utcDeparture(flight.departsAt)}</td>
                                    <td>{flight.status === 'scheduled' ? 'Scheduled' : 'Cancelled'}</td>
                                    <td>
                                        {flight.status === 'scheduled' ? (
                                            <>
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        setEditingId(flight.id);
                                                        setEditingVersion(flight.version);
                                                        setNewDeparture(flight.departsAt.slice(0, 16));
                                                    }}
                                                >
                                                    Reschedule
                                                </button>
                                                <button type="button" onClick={() => void cancelFlight(flight)}>
                                                    Cancel flight
                                                </button>
                                                {editingId === flight.id ? (
                                                    <>
                                                        <label>
                                                            New departure (UTC)
                                                            <input
                                                                type="datetime-local"
                                                                value={newDeparture}
                                                                onChange={(event) => setNewDeparture(event.target.value)}
                                                            />
                                                        </label>
                                                        <button type="button" onClick={() => void reschedule(flight)}>
                                                            Save
                                                        </button>
                                                    </>
                                                ) : null}
                                            </>
                                        ) : null}
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </section>
        </main>
    );
}
