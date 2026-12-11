// The map: one marker per airport, one line per scheduled flight. PROVIDED - DO NOT MODIFY.
import { useEffect, useRef } from 'react';
import Feature from 'ol/Feature';
import OlMap from 'ol/Map';
import View from 'ol/View';
import { LineString, Point } from 'ol/geom';
import { Tile as TileLayer, Vector as VectorLayer } from 'ol/layer';
import { fromLonLat } from 'ol/proj';
import { OSM, Vector as VectorSource } from 'ol/source';
import { Circle, Fill, Stroke, Style, Text } from 'ol/style';
import 'ol/ol.css';
import type { Airport, Flight } from '../shared/types.ts';

export interface AirportMapProps {
    airports: Airport[];
    flights: Flight[];
    selectedAirportId: string | null;
    /** Called with the clicked airport, or null when the click deselects (the selected airport, or no airport). */
    onSelectAirport: (airportId: string | null) => void;
}

export function AirportMap({ airports, flights, selectedAirportId, onSelectAirport }: AirportMapProps) {
    const element = useRef<HTMLDivElement>(null);
    const source = useRef(new VectorSource());
    const latest = useRef({ selectedAirportId, onSelectAirport });

    useEffect(() => {
        latest.current = { selectedAirportId, onSelectAirport };
    });

    useEffect(() => {
        const map = new OlMap({
            target: element.current!,
            layers: [new TileLayer({ source: new OSM() }), new VectorLayer({ source: source.current })],
            view: new View({ center: fromLonLat([-98.35, 39.5]), zoom: 3.6 }),
        });
        const airportAt = (pixel: number[]) =>
            map.forEachFeatureAtPixel(pixel, (feature) => feature.get('airportId') as string | undefined, { hitTolerance: 4 });
        map.on('click', (event) => {
            const clicked = airportAt(event.pixel) ?? null;
            const { selectedAirportId: selected, onSelectAirport: select } = latest.current;
            select(clicked === selected ? null : clicked);
        });
        map.on('pointermove', (event) => {
            element.current!.style.cursor = airportAt(event.pixel) ? 'pointer' : '';
        });
        return () => map.setTarget(undefined);
    }, []);

    useEffect(() => {
        const position = (airport: Airport) => fromLonLat([airport.longitudeDeg, airport.latitudeDeg]);
        const byId = new Map(airports.map((airport) => [airport.id, airport]));

        const routes = flights
            .filter((flight) => flight.status === 'scheduled')
            .map((flight) => {
                const route = new Feature(
                    new LineString([position(byId.get(flight.originId)!), position(byId.get(flight.destinationId)!)]),
                );
                route.setStyle(new Style({ stroke: new Stroke({ color: '#1565c0', width: 2 }) }));
                return route;
            });
        const markers = airports.map((airport) => {
            const selected = airport.id === selectedAirportId;
            const marker = new Feature({ geometry: new Point(position(airport)), airportId: airport.id });
            marker.setStyle(
                new Style({
                    zIndex: selected ? 2 : 1,
                    image: new Circle({
                        radius: selected ? 10 : 7,
                        fill: new Fill({ color: selected ? '#e65100' : '#2e7d32' }),
                        stroke: new Stroke({ color: '#fff', width: 2 }),
                    }),
                    text: new Text({
                        text: airport.id,
                        font: '12px sans-serif',
                        offsetY: -18,
                        stroke: new Stroke({ color: '#fff', width: 3 }),
                    }),
                }),
            );
            return marker;
        });

        source.current.clear();
        source.current.addFeatures([...routes, ...markers]);
    }, [airports, flights, selectedAirportId]);

    return <div ref={element} className="map" />;
}
