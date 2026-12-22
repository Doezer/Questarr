/**
 * Ready-made hardware profiles for popular handhelds. The values are the public
 * specifications of each device; free disk space is left out because it depends on the
 * storage the player installed, so the user types it in.
 *
 * Handhelds share system memory between the CPU and the GPU, so `vramMb` is the default
 * amount reserved for graphics, not a separate pool.
 */
export interface HardwarePreset {
  key: string;
  label: string;
  cpuName: string;
  gpuName: string;
  ramMb: number;
  vramMb: number;
  os: string;
}

export const HARDWARE_PRESETS: readonly HardwarePreset[] = [
  {
    key: "steam-deck-lcd",
    label: "Steam Deck (LCD)",
    cpuName: "AMD Custom APU 0405 (Zen 2, 4 cores)",
    gpuName: "AMD RDNA 2 integrated (8 CU)",
    ramMb: 16384,
    vramMb: 1024,
    os: "SteamOS",
  },
  {
    key: "steam-deck-oled",
    label: "Steam Deck (OLED)",
    cpuName: "AMD Custom APU 0932 (Zen 2, 4 cores)",
    gpuName: "AMD RDNA 2 integrated (8 CU)",
    ramMb: 16384,
    vramMb: 1024,
    os: "SteamOS",
  },
  {
    key: "rog-ally",
    label: "ASUS ROG Ally (Z1 Extreme)",
    cpuName: "AMD Ryzen Z1 Extreme (Zen 4, 8 cores)",
    gpuName: "AMD RDNA 3 integrated (12 CU)",
    ramMb: 16384,
    vramMb: 4096,
    os: "Windows 11",
  },
  {
    key: "legion-go",
    label: "Lenovo Legion Go (Z1 Extreme)",
    cpuName: "AMD Ryzen Z1 Extreme (Zen 4, 8 cores)",
    gpuName: "AMD RDNA 3 integrated (12 CU)",
    ramMb: 16384,
    vramMb: 4096,
    os: "Windows 11",
  },
];

export function findHardwarePreset(key: string): HardwarePreset | undefined {
  return HARDWARE_PRESETS.find((preset) => preset.key === key);
}
