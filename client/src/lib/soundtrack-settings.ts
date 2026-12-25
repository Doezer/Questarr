import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";

export interface SoundtrackSettings {
  enabled: boolean;
  hoverPreview: boolean;
}

export const SOUNDTRACK_SETTINGS_KEY = ["/api/settings/soundtrack"];

/**
 * Nothing audio is shown or asked for until the setting has been read: a failed read must not
 * override a saved "off".
 */
export function useSoundtrackSettings({ active = true } = {}): SoundtrackSettings {
  const { data } = useQuery<Partial<SoundtrackSettings>>({
    queryKey: SOUNDTRACK_SETTINGS_KEY,
    queryFn: async () => (await apiRequest("GET", "/api/settings/soundtrack")).json(),
    enabled: active,
    // The switch may be flipped in another tab or on another device.
    staleTime: 60_000,
    refetchOnWindowFocus: "always",
    retry: false,
  });
  const enabled = data !== undefined && data.enabled !== false;
  return { enabled, hoverPreview: enabled && data?.hoverPreview === true };
}
