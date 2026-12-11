// Maintenance switches (Admin → Maintenance). The owner turns a service off and
// everyone sees "in maintenance" when they try to use it. Read live from Supabase.
import { useEffect, useSyncExternalStore } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";

export type Service = "downloader" | "render" | "rapidapi" | "chat" | "multiplayer" | "calls";
export const SERVICES: [Service, string, string][] = [
  ["downloader", "Whole Downloader page", "Greys out the Downloader for everyone except admins"],
  ["render", "Render downloader", "Vortex's own download server"],
  ["rapidapi", "RapidAPI downloader", "The backup downloader (daily limit)"],
  ["chat", "Supabase chat", "Chat, messages and parties' invites"],
  ["multiplayer", "Cloudflare Hexdrift multiplayer", "Hexdrift parties"],
  ["calls", "Cloudflare video calls", "Video and audio calls in Chat (up to 25 people)"],
];
export const LABEL = Object.fromEntries(SERVICES.map(([k, l]) => [k, l])) as Record<Service, string>;

let off = new Set<Service>();
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
export const isOff = (s: Service) => off.has(s);
const sub = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
const get = () => off;
export function useMaintenance(): Set<Service> { return useSyncExternalStore(sub, get, get); }

// ── RapidAPI quota, as reported by the API's own headers ───────────────────
export type RapidApi = "lookup" | "download";
export interface Usage { api: RapidApi; remaining: number; quota: number | null; updated_at: string }
let client: SupabaseClient | null = null;
const lastSent = new Map<RapidApi, number>();
/** Call with any RapidAPI response: shares the quota left with the Admin page. */
export function noteRapid(api: RapidApi, res: Response) {
  const left = Number(res.headers.get("x-ratelimit-requests-remaining") ?? NaN);
  const quota = Number(res.headers.get("x-ratelimit-requests-limit") ?? NaN);
  if (!client || !Number.isFinite(left) || lastSent.get(api) === left) return;
  lastSent.set(api, left);
  void client.rpc("report_rapid_usage", { p_api: api, p_remaining: left, p_quota: Number.isFinite(quota) ? quota : null });
}
export async function rapidUsage(sb: SupabaseClient): Promise<Usage[]> {
  const { data } = await sb.from("rapid_usage").select("*");
  return (data ?? []) as Usage[];
}

/** Keeps the switches live while the site's Supabase connection is up. */
export function useMaintenanceSync(sb: SupabaseClient | null) {
  useEffect(() => {
    client = sb;
    if (!sb) return;
    const load = async () => {
      const { data } = await sb.from("maintenance").select("service, off");
      if (!data) return;
      off = new Set((data as { service: Service; off: boolean }[]).filter((r) => r.off).map((r) => r.service));
      emit();
    };
    void load();
    const ch = sb.channel("vortex-maintenance").on("postgres_changes", { event: "*", schema: "public", table: "maintenance" }, () => void load()).subscribe();
    return () => { void sb.removeChannel(ch); };
  }, [sb]);
}

export async function setService(sb: SupabaseClient, s: Service, value: boolean) {
  const { error } = await sb.from("maintenance").upsert({ service: s, off: value, updated_at: new Date().toISOString() });
  if (error) throw error;
  off = new Set(off); if (value) off.add(s); else off.delete(s);
  emit();
}

export const maintenanceText = (s: Service) => s === "downloader" || s === "render" || s === "rapidapi"
  ? "The Downloader is in maintenance. It'll be available again later."
  : `${s === "chat" ? "Chat" : s === "calls" ? "Video calls" : "Hexdrift multiplayer"} is in maintenance. It'll be available again later.`;

export function MaintenanceNotice({ service, className = "vx-card" }: { service: Service; className?: string }) {
  return (
    <div className={`${className} vx-maint`} role="status">
      <span className="vx-maint-icon" aria-hidden="true">🛠️</span>
      <div><strong>In maintenance</strong><p className="vx-muted">{maintenanceText(service)}</p></div>
    </div>
  );
}
