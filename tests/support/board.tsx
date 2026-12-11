// Opens your board in a simulated browser (jsdom), connected to your server. PROVIDED - DO NOT MODIFY.
//
// The map cannot draw in jsdom, so a stand-in with the same props replaces it: a button per airport,
// named "Map LAX".
import { createServer, request as forward, type IncomingMessage } from 'node:http';
import { once } from 'node:events';
import type { Socket } from 'node:net';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { EventSource } from 'eventsource';
import { vi } from 'vitest';
import type { AirportMapProps } from '../../client/AirportMap.tsx';
import { startServer, type TestServer } from './server.ts';

vi.mock('../../client/AirportMap.tsx', () => ({
    AirportMap: ({ airports, selectedAirportId, onSelectAirport }: AirportMapProps) =>
        airports.map(({ id }) => (
            <button
                key={id}
                aria-pressed={id === selectedAirportId}
                onClick={() => onSelectAirport(id === selectedAirportId ? null : id)}
            >
                Map {id}
            </button>
        )),
}));

const nodeFetch = globalThis.fetch;
globalThis.fetch = (input, init) =>
    nodeFetch(typeof input === 'string' ? new URL(input, window.location.href) : input, init);
Object.assign(globalThis, { EventSource });

export interface TestBoard {
    server: TestServer;
    user: ReturnType<typeof userEvent.setup>;
    /** The next request with this method reaches the server, but its answer never reaches the board. */
    loseNextAnswer(method: 'POST' | 'PATCH'): void;
    /** The flight rows as text, in the order shown. */
    rows(): string[];
    /** The row whose text contains all of these. */
    row(...texts: string[]): HTMLElement;
    /** Fills in the booking form; `departure` is "2026-12-07T14:30". Does not click Book. */
    fillBooking(booking: { aircraft: string; from: string; to: string; departure: string }): Promise<void>;
    close(): Promise<void>;
}

/** Starts your server and opens your board. `prepare` runs before the board opens. */
export async function openBoard(prepare?: (server: TestServer) => Promise<unknown>): Promise<TestBoard> {
    const server = await startServer();
    try {
        await prepare?.(server);
    } catch (error) {
        await server.kill();
        throw error;
    }
    const connection = await connect(server.url);
    vi.resetModules();
    const { FlightBoard } = await import('../../client/FlightBoard.tsx');
    const user = userEvent.setup();
    render(<FlightBoard />);

    const rowElements = () =>
        within(screen.getByRole('table', { name: 'Flights' })).queryAllByRole('row').filter((row) => row.querySelector('td'));

    return {
        server,
        user,
        loseNextAnswer: connection.loseNextAnswer,
        rows: () => rowElements().map((row) => row.textContent ?? ''),
        row(...texts) {
            const found = rowElements().find((row) => texts.every((text) => row.textContent?.includes(text)));
            if (!found) throw new Error(`No flight row contains ${texts.join(', ')}`);
            return found;
        },
        async fillBooking({ aircraft, from, to, departure }) {
            const form = within(await screen.findByRole('form', { name: 'Book a flight' }));
            for (const [label, text] of [['Aircraft', aircraft], ['From', from], ['To', to]]) {
                const select = form.getByLabelText(label);
                await user.selectOptions(select, within(select).getByRole('option', { name: new RegExp(text) }));
            }
            const input = form.getByLabelText('Departure (UTC)');
            await user.clear(input);
            await user.type(input, departure);
        },
        async close() {
            cleanup();
            await connection.close();
            await server.kill();
        },
    };
}

/** The network between the board and the server: http://localhost:4317, the address of the page. */
async function connect(serverUrl: string) {
    let lostMethod: string | undefined;
    const sockets = new Set<Socket>();
    const options = ({ url, method, headers }: IncomingMessage) => ({ method, headers, agent: false as const, path: url });

    const proxy = createServer((request, response) => {
        const lost = request.method === lostMethod;
        if (lost) lostMethod = undefined;
        const upstream = forward(serverUrl, options(request), (answer) => {
            if (lost) {
                answer.resume().on('end', () => response.destroy());
            } else {
                response.writeHead(answer.statusCode!, answer.headers);
                answer.pipe(response);
                answer.on('error', () => response.destroy());
            }
        });
        upstream.on('error', () => response.destroy());
        response.on('close', () => upstream.destroy());
        request.pipe(upstream);
    });
    proxy.on('upgrade', (request, socket) => {
        const upstream = forward(serverUrl, options(request));
        upstream.on('upgrade', (answer, upstreamSocket) => {
            const headers = Object.entries(answer.headers).map(([name, value]) => `${name}: ${value}\r\n`);
            socket.write(`HTTP/1.1 101 Switching Protocols\r\n${headers.join('')}\r\n`);
            upstreamSocket.pipe(socket).pipe(upstreamSocket);
            upstreamSocket.on('error', () => socket.destroy()).on('close', () => socket.destroy());
            socket.on('error', () => upstreamSocket.destroy()).on('close', () => upstreamSocket.destroy());
        });
        upstream.on('response', () => socket.destroy()).on('error', () => socket.destroy());
        upstream.end();
    });
    proxy.on('connection', (socket) => {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
    });
    proxy.listen(4317, 'localhost');
    await once(proxy, 'listening');

    return {
        loseNextAnswer(method: string) {
            lostMethod = method;
        },
        async close() {
            const closed = new Promise((done) => proxy.close(done));
            for (const socket of sockets) socket.destroy();
            await closed;
        },
    };
}
