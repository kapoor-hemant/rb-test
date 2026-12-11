// YOUR CODE: the dispatch board.
import { useState } from 'react';
import { airports } from '../shared/fleet.ts';
import { AirportMap } from './AirportMap.tsx';

export function FlightBoard() {
    const [selectedAirportId, setSelectedAirportId] = useState<string | null>(null);

    return (
        <main className="board">
            <h1>Ribbit Dispatch Board</h1>
            <AirportMap
                airports={airports}
                flights={[]}
                selectedAirportId={selectedAirportId}
                onSelectAirport={setSelectedAirportId}
            />
            <section>The flights go here.</section>
        </main>
    );
}
