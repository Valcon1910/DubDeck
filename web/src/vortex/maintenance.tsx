// Maintenance switches (Admin → Maintenance). The owner turns a service off and
// everyone sees "in maintenance" when they try to use it. Read live from Supabase.
import { useEffect, useSyncExternalStore } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";

export type Service = "render" | "rapidapi" | "chat" | "multiplayer";
export const SERVICES: [Service, string, string][] = [
  ["render", "Render downloader", "Vortex's own download server"],
  ["rapidapi", "RapidAPI downloader", "The backup downloader (daily limit)"],
  ["chat", "Supabase chat", "Chat, messages and parties' invites"],
  ["multiplayer", "Cloudflare Hexdrift multiplayer", "Hexdrift parties"],
];
export const LABEL = Object.fromEntries(SERVICES.map(([k, l]) => [k, l])) as Record<Service, string>;

let off = new Set<Service>();
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
export const isOff = (s: Service) => off.has(s);
const sub = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
const get = () => off;
export function useMaintenance(): Set<Service> { return useSyncExternalStore(sub, get, get); }

/** Keeps the switches live while the site's Supabase connection is up. */
export function useMaintenanceSync(sb: SupabaseClient | null) {
  useEffect(() => {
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

export const maintenanceText = (s: Service) => s === "render" || s === "rapidapi"
  ? "The Downloader is in maintenance. It'll be available again later."
  : `${s === "chat" ? "Chat" : "Hexdrift multiplayer"} is in maintenance. It'll be available again later.`;

export function MaintenanceNotice({ service, className = "vx-card" }: { service: Service; className?: string }) {
  return (
    <div className={`${className} vx-maint`} role="status">
      <span className="vx-maint-icon" aria-hidden="true">🛠️</span>
      <div><strong>In maintenance</strong><p className="vx-muted">{maintenanceText(service)}</p></div>
    </div>
  );
}
