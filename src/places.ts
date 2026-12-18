// Suggested starting points for "Surprise me" and Popular destinations.
// Suggestions only: any place on Earth can be searched or pinned. The car
// always spawns on the nearest valid road found in live map data.
export interface Suggestion { name: string; detail: string; lat: number; lon: number; cc: string }
export const SUGGESTIONS: Suggestion[] = [
  { name: 'Shibuya Crossing', detail: 'Tokyo, Japan', lat: 35.6595, lon: 139.7005, cc: 'JP' },
  { name: 'Boulevard Albert 1er', detail: 'Monte Carlo, Monaco', lat: 43.7347, lon: 7.4206, cc: 'MC' },
  { name: 'Bixby Creek Bridge', detail: 'Big Sur, California, USA', lat: 36.3715, lon: -121.9017, cc: 'US' },
  { name: 'Positano', detail: 'Amalfi Coast, Italy', lat: 40.6281, lon: 14.485, cc: 'IT' },
  { name: 'Azadi Square', detail: 'Tehran, Iran', lat: 35.6997, lon: 51.338, cc: 'IR' },
  { name: 'Champs-Élysées', detail: 'Paris, France', lat: 48.8698, lon: 2.3075, cc: 'FR' },
  { name: 'Westminster Bridge', detail: 'London, England', lat: 51.5007, lon: -0.1218, cc: 'GB' },
  { name: 'Times Square', detail: 'New York, USA', lat: 40.758, lon: -73.9855, cc: 'US' },
  { name: 'Avenida Paulista', detail: 'São Paulo, Brazil', lat: -23.5614, lon: -46.6559, cc: 'BR' },
  { name: 'Chapman’s Peak Drive', detail: 'Cape Town, South Africa', lat: -34.088, lon: 18.358, cc: 'ZA' },
  { name: 'Sheikh Zayed Road', detail: 'Dubai, UAE', lat: 25.1972, lon: 55.2744, cc: 'AE' },
  { name: 'Kirribilli', detail: 'Sydney, Australia', lat: -33.847, lon: 151.211, cc: 'AU' },
  { name: 'Gion', detail: 'Kyoto, Japan', lat: 35.0037, lon: 135.7788, cc: 'JP' },
  { name: 'Alfama', detail: 'Lisbon, Portugal', lat: 38.7114, lon: -9.13, cc: 'PT' },
  { name: 'Transfăgărășan', detail: 'Carpathians, Romania', lat: 45.6036, lon: 24.6167, cc: 'RO' },
  { name: 'Hallgrímskirkja', detail: 'Reykjavík, Iceland', lat: 64.1417, lon: -21.9266, cc: 'IS' },
];
export function surprise(exclude?: string): Suggestion {
  const pool = SUGGESTIONS.filter((s) => s.name !== exclude);
  return pool[Math.floor(Math.random() * pool.length)];
}
