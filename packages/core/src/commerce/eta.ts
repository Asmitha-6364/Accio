/**
 * Delivery ETA and fee calculation for Twiggy Genie.
 *
 * Speed & distance assumptions:
 * - Great-circle distance is computed using the Haversine formula (Earth radius = 6371 km).
 * - Road tortuosity factor = 1.3 (converts straight-line km to approximate urban road km).
 * - Average urban delivery speed = 22 km/h (reflects traffic, signals, and handover in
 *   Indian metro cities: Bengaluru, Mumbai, Delhi, Hyderabad, Pune, Chennai).
 * - Minimum travel time floor = 8 minutes (pickup, parking, and doorstep handoff overhead).
 * - Delivery ETA = dish prep_minutes + travel_minutes.
 *
 * Pricing assumptions (integer INR rupees):
 * - Delivery fee: flat ₹25 for road distance <= 3 km; beyond 3 km, ₹25 + ₹8 per additional km
 *   (rounded up), capped at ₹79.
 * - Tax (GST): 5% of subtotal, rounded to nearest rupee.
 * - Total = subtotal + delivery_fee + tax_amount.
 */

export const EARTH_RADIUS_KM = 6371;
export const ROAD_TORTUOSITY_FACTOR = 1.3;
export const AVERAGE_DELIVERY_SPEED_KMH = 22;
export const MIN_TRAVEL_MINUTES = 8;
export const BASE_DELIVERY_FEE_INR = 25;
export const BASE_DELIVERY_DISTANCE_KM = 3;
export const EXTRA_KM_FEE_INR = 8;
export const MAX_DELIVERY_FEE_INR = 79;
export const GST_RATE = 0.05;

export interface Coordinates {
  readonly lat: number;
  readonly lng: number;
}

export interface TravelEstimate {
  readonly distanceKm: number;
  readonly roadDistanceKm: number;
  readonly travelMinutes: number;
}

export interface OrderPricing {
  readonly subtotal: number;
  readonly deliveryFee: number;
  readonly taxAmount: number;
  readonly totalAmount: number;
}

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

export function haversineDistanceKm(from: Coordinates, to: Coordinates): number {
  const dLat = toRadians(to.lat - from.lat);
  const dLng = toRadians(to.lng - from.lng);
  const lat1 = toRadians(from.lat);
  const lat2 = toRadians(to.lat);

  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const a = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLng * sinDLng;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));

  return Number((EARTH_RADIUS_KM * c).toFixed(2));
}

export function estimateTravel(from: Coordinates, to: Coordinates): TravelEstimate {
  const distanceKm = haversineDistanceKm(from, to);
  const roadDistanceKm = Number((distanceKm * ROAD_TORTUOSITY_FACTOR).toFixed(2));
  const rawMinutes = (roadDistanceKm / AVERAGE_DELIVERY_SPEED_KMH) * 60;
  const travelMinutes = Math.max(MIN_TRAVEL_MINUTES, Math.ceil(rawMinutes));

  return {
    distanceKm,
    roadDistanceKm,
    travelMinutes,
  };
}

export function calculateEtaMinutes(prepMinutes: number, travelMinutes: number): number {
  return Math.max(0, Math.ceil(prepMinutes)) + Math.max(MIN_TRAVEL_MINUTES, Math.ceil(travelMinutes));
}

export function calculateDeliveryFee(roadDistanceKm: number): number {
  if (roadDistanceKm <= BASE_DELIVERY_DISTANCE_KM) {
    return BASE_DELIVERY_FEE_INR;
  }
  const extraKm = Math.ceil(roadDistanceKm - BASE_DELIVERY_DISTANCE_KM);
  return Math.min(MAX_DELIVERY_FEE_INR, BASE_DELIVERY_FEE_INR + extraKm * EXTRA_KM_FEE_INR);
}

export function calculateOrderPricing(subtotalInr: number, roadDistanceKm: number): OrderPricing {
  if (subtotalInr <= 0) {
    return { subtotal: 0, deliveryFee: 0, taxAmount: 0, totalAmount: 0 };
  }
  const subtotal = Math.round(subtotalInr);
  const deliveryFee = calculateDeliveryFee(roadDistanceKm);
  const taxAmount = Math.round(subtotal * GST_RATE);
  const totalAmount = subtotal + deliveryFee + taxAmount;
  return { subtotal, deliveryFee, taxAmount, totalAmount };
}
