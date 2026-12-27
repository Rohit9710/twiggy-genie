import { config } from '../config.ts';

export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
/** City traffic: about 20 km/h, so 3 minutes per km. */
export const travelMinutes = (km: number) => Math.ceil(km * 3);
export const etaMinutes = (prep: number, km: number) => prep + travelMinutes(km);

export function withinHours(hours: string, now = new Date()): boolean {
  const ist = new Date(now.getTime() + 5.5 * 3600_000);
  const cur = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  const [from, to] = hours.split('-').map((t) => { const [h, m] = t.split(':').map(Number); return h! * 60 + m!; }) as [number, number];
  return from <= to ? cur >= from && cur < to : cur >= from || cur < to;
}
export const isOpenNow = (r: { is_open: boolean; open_hours: string }, now?: Date) =>
  r.is_open && (!config.enforceOpenHours || withinHours(r.open_hours, now));
