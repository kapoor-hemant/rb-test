// Ribbit's airports and aircraft, and how long a flight takes. PROVIDED - DO NOT MODIFY.
import type { Aircraft, Airport } from "./types.ts";

/** An aircraft stays on the ground at least this long between two flights. */
export const TURNAROUND_MINUTES = 45;

const CRUISE_SPEED_KMH = 400;
const EARTH_RADIUS_KM = 6371;

export const aircraft: Aircraft[] = [
  { id: "a1", registration: "RB-101" },
  { id: "a2", registration: "RB-102" },
  { id: "a3", registration: "RB-103" },
  { id: "a4", registration: "RB-104" },
];

export const airports: Airport[] = [
  {
    id: "LAX",
    name: "Los Angeles International",
    city: "Los Angeles",
    latitudeDeg: 33.9425,
    longitudeDeg: -118.4081,
  },
  {
    id: "SFO",
    name: "San Francisco International",
    city: "San Francisco",
    latitudeDeg: 37.6189,
    longitudeDeg: -122.375,
  },
  {
    id: "JFK",
    name: "John F. Kennedy International",
    city: "New York",
    latitudeDeg: 40.6413,
    longitudeDeg: -73.7781,
  },
  {
    id: "ORD",
    name: "O'Hare International",
    city: "Chicago",
    latitudeDeg: 41.9742,
    longitudeDeg: -87.9073,
  },
  {
    id: "ATL",
    name: "Hartsfield-Jackson Atlanta International",
    city: "Atlanta",
    latitudeDeg: 33.6407,
    longitudeDeg: -84.4277,
  },
  {
    id: "DEN",
    name: "Denver International",
    city: "Denver",
    latitudeDeg: 39.8561,
    longitudeDeg: -104.6737,
  },
  {
    id: "SEA",
    name: "Seattle-Tacoma International",
    city: "Seattle",
    latitudeDeg: 47.4502,
    longitudeDeg: -122.3088,
  },
  {
    id: "PHX",
    name: "Phoenix Sky Harbor International",
    city: "Phoenix",
    latitudeDeg: 33.4343,
    longitudeDeg: -112.0116,
  },
  {
    id: "MIA",
    name: "Miami International",
    city: "Miami",
    latitudeDeg: 25.7932,
    longitudeDeg: -80.2906,
  },
  {
    id: "BUR",
    name: "Hollywood Burbank",
    city: "Burbank",
    latitudeDeg: 34.2007,
    longitudeDeg: -118.3585,
  },
  {
    id: "SBA",
    name: "Santa Barbara",
    city: "Santa Barbara",
    latitudeDeg: 34.4262,
    longitudeDeg: -119.8403,
  },
  {
    id: "SMO",
    name: "Santa Monica",
    city: "Santa Monica",
    latitudeDeg: 34.0158,
    longitudeDeg: -118.4513,
  },
];

/** Flight time between two airports, in whole minutes. */
export function flightMinutes(origin: Airport, destination: Airport): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const h =
    Math.sin(rad(destination.latitudeDeg - origin.latitudeDeg) / 2) ** 2 +
    Math.cos(rad(origin.latitudeDeg)) *
      Math.cos(rad(destination.latitudeDeg)) *
      Math.sin(rad(destination.longitudeDeg - origin.longitudeDeg) / 2) ** 2;
  const distanceKm = 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(h));
  return Math.ceil((distanceKm / CRUISE_SPEED_KMH) * 60);
}
