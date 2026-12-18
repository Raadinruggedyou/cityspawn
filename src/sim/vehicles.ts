// Original vehicle catalogue. Prices are display copies; the server catalogue
// (server/catalog.mjs) is authoritative for anything charged.
export interface VehicleSpec {
  id: string; name: string; tagline: string; priceCents: number;
  mass: number; wheelbase: number; track: number; length: number; width: number; height: number; wheelRadius: number;
  peakTorque: number; peakRpm: number; idleRpm: number; redline: number; gears: number[]; finalDrive: number; reverseRatio: number;
  cdA: number; crr: number; brakeDecel: number; grip: number; latAccMax: number; lockDeg: number;
  steerRampS: number; recenterS: number; reverseMax: number; driveBias: number;
  suspension: { pitch: number; roll: number };
  sound: { cylinders: number; character: number };
  shape: 'coupe' | 'roadster' | 'hatch' | 'midengine';
  defaultColor: string;
}

export const VEHICLES: VehicleSpec[] = [
  {
    id: 'coupe', name: 'Starter Coupe', tagline: 'Balanced, quiet and easy to place on narrow streets.', priceCents: 0,
    mass: 1450, wheelbase: 2.7, track: 1.58, length: 4.55, width: 1.84, height: 1.34, wheelRadius: 0.33,
    peakTorque: 262, peakRpm: 4400, idleRpm: 850, redline: 6800, gears: [3.5, 2.1, 1.45, 1.1, 0.87, 0.7], finalDrive: 3.55, reverseRatio: 3.3,
    cdA: 0.62, crr: 0.012, brakeDecel: 9.05, grip: 1.0, latAccMax: 7.5, lockDeg: 32, steerRampS: 0.24, recenterS: 0.18, reverseMax: 7, driveBias: 0.55,
    suspension: { pitch: 0.012, roll: 0.022 }, sound: { cylinders: 6, character: 0.5 }, shape: 'coupe', defaultColor: '#c9ced6',
  },
  {
    id: 'roadster', name: 'Vintage Roadster', tagline: 'Light, open-top and happiest on a winding coast road.', priceCents: 199,
    mass: 1050, wheelbase: 2.35, track: 1.4, length: 4.0, width: 1.62, height: 1.22, wheelRadius: 0.31,
    peakTorque: 175, peakRpm: 3800, idleRpm: 800, redline: 6000, gears: [3.3, 1.95, 1.35, 1.0], finalDrive: 3.9, reverseRatio: 3.4,
    cdA: 0.7, crr: 0.014, brakeDecel: 8.2, grip: 0.9, latAccMax: 6.6, lockDeg: 34, steerRampS: 0.28, recenterS: 0.2, reverseMax: 6, driveBias: 0.55,
    suspension: { pitch: 0.02, roll: 0.035 }, sound: { cylinders: 4, character: 0.25 }, shape: 'roadster', defaultColor: '#2f5d50',
  },
  {
    id: 'hatch', name: 'Rally Hatch', tagline: 'Short, eager and quick to turn in. Grips on rough lanes.', priceCents: 299,
    mass: 1280, wheelbase: 2.52, track: 1.55, length: 4.1, width: 1.8, height: 1.45, wheelRadius: 0.32,
    peakTorque: 360, peakRpm: 3600, idleRpm: 900, redline: 7000, gears: [3.4, 2.05, 1.45, 1.12, 0.9, 0.76], finalDrive: 3.9, reverseRatio: 3.4,
    cdA: 0.68, crr: 0.013, brakeDecel: 9.4, grip: 1.05, latAccMax: 8.2, lockDeg: 33, steerRampS: 0.2, recenterS: 0.16, reverseMax: 7, driveBias: 1.0,
    suspension: { pitch: 0.016, roll: 0.028 }, sound: { cylinders: 4, character: 0.85 }, shape: 'hatch', defaultColor: '#e8edf2',
  },
  {
    id: 'gt', name: 'Mid-Engine GT', tagline: 'Low and wide. Strong brakes and a sharp, rising engine note.', priceCents: 399,
    mass: 1420, wheelbase: 2.62, track: 1.66, length: 4.5, width: 1.95, height: 1.16, wheelRadius: 0.34,
    peakTorque: 560, peakRpm: 5500, idleRpm: 950, redline: 8200, gears: [3.1, 2.1, 1.6, 1.25, 1.0, 0.82, 0.68], finalDrive: 3.7, reverseRatio: 3.2,
    cdA: 0.58, crr: 0.012, brakeDecel: 11.0, grip: 1.15, latAccMax: 8.8, lockDeg: 30, steerRampS: 0.2, recenterS: 0.16, reverseMax: 7, driveBias: 0.62,
    suspension: { pitch: 0.008, roll: 0.014 }, sound: { cylinders: 8, character: 1 }, shape: 'midengine', defaultColor: '#8496ff',
  },
];
export const vehicle = (id: string) => VEHICLES.find((v) => v.id === id) ?? VEHICLES[0];
