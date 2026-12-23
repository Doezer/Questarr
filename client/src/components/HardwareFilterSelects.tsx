import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  HARDWARE_FILTER_LABELS,
  HARDWARE_FILTER_MODES,
  isHardwareFilterMode,
  type HardwareFilterMode,
} from "@/lib/hardware-fit";
import type { HardwareProfile } from "@shared/schema";

interface HardwareFilterSelectsProps {
  profiles: HardwareProfile[];
  profileId: string;
  onProfileChange: (id: string) => void;
  mode: HardwareFilterMode;
  onModeChange: (mode: HardwareFilterMode) => void;
}

/** Library filter: which hardware profile to compare with, and how well a game must fit it. */
export default function HardwareFilterSelects({
  profiles,
  profileId,
  onProfileChange,
  mode,
  onModeChange,
}: Readonly<HardwareFilterSelectsProps>) {
  return (
    <>
      <div className="space-y-2">
        <Label htmlFor="library-hardware-filter">Hardware fit</Label>
        <Select value={mode} onValueChange={(v) => isHardwareFilterMode(v) && onModeChange(v)}>
          <SelectTrigger id="library-hardware-filter">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {HARDWARE_FILTER_MODES.map((value) => (
              <SelectItem key={value} value={value}>
                {HARDWARE_FILTER_LABELS[value]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-2">
        <Label htmlFor="library-hardware-profile">Hardware profile</Label>
        <Select value={profileId} onValueChange={onProfileChange}>
          <SelectTrigger id="library-hardware-profile">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {profiles.map((profile) => (
              <SelectItem key={profile.id} value={profile.id}>
                {profile.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </>
  );
}
