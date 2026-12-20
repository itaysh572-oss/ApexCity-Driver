export type DistrictId = 'downtown' | 'harbor' | 'oldtown' | 'beach' | 'hills' | 'industrial' | 'ring';

export interface DistrictInfo {
  id: DistrictId;
  name: string;
  color: string; // map tint
  radio: string; // preferred station id
  traffic: string[]; // car tags spawned here (by weight)
  trafficDensity: number; // relative
  pedDensity: number;
  ambience: 'city' | 'harbor' | 'beach' | 'wind' | 'industrial';
}

export const DISTRICTS: Record<DistrictId, DistrictInfo> = {
  downtown: {
    id: 'downtown',
    name: 'THE SPIRE',
    color: '#3a6bd8',
    radio: 'neon',
    traffic: ['taxi', 'taxi', 'luxury', 'traffic', 'traffic', 'ev', 'bus', 'suv'],
    trafficDensity: 1.3,
    pedDensity: 1.5,
    ambience: 'city',
  },
  harbor: {
    id: 'harbor',
    name: 'HARBOR',
    color: '#d88a3a',
    radio: 'bass',
    traffic: ['heavy', 'heavy', 'traffic', 'suv', 'muscle'],
    trafficDensity: 0.8,
    pedDensity: 0.5,
    ambience: 'harbor',
  },
  oldtown: {
    id: 'oldtown',
    name: 'OLD TOWN',
    color: '#c45a5a',
    radio: 'lofi',
    traffic: ['traffic', 'hot-hatch', 'classic', 'traffic', 'joke'],
    trafficDensity: 0.9,
    pedDensity: 1.2,
    ambience: 'city',
  },
  beach: {
    id: 'beach',
    name: 'SUNSET BEACH',
    color: '#e8c25a',
    radio: 'neon',
    traffic: ['convertible', 'classic', 'luxury', 'traffic', 'jdm', 'suv'],
    trafficDensity: 0.9,
    pedDensity: 1.3,
    ambience: 'beach',
  },
  hills: {
    id: 'hills',
    name: 'THE HILLS',
    color: '#5ab86a',
    radio: 'lofi',
    traffic: ['jdm', 'super', 'luxury', 'traffic'],
    trafficDensity: 0.35,
    pedDensity: 0.1,
    ambience: 'wind',
  },
  industrial: {
    id: 'industrial',
    name: 'OLD AIRPORT',
    color: '#8a8a9a',
    radio: 'bass',
    traffic: ['heavy', 'traffic', 'muscle', 'heavy', 'suv'],
    trafficDensity: 0.7,
    pedDensity: 0.3,
    ambience: 'industrial',
  },
  ring: {
    id: 'ring',
    name: 'RING EXPRESSWAY',
    color: '#b04bff',
    radio: 'neon',
    traffic: ['traffic', 'super', 'suv', 'heavy', 'luxury', 'ev'],
    trafficDensity: 1.0,
    pedDensity: 0,
    ambience: 'city',
  },
};

/** District lookup by world position. Layout: ocean to the south (+z), mountains to the north (-z). */
export function districtAt(x: number, z: number): DistrictId {
  if (z < -790) return 'hills';
  if (x > 430) return z > 560 ? 'beach' : 'industrial';
  if (x < -400) return z > 280 ? 'harbor' : 'oldtown';
  if (z > 440) return 'beach';
  return 'downtown';
}
