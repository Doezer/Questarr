import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  isLinuxFilterMode,
  LINUX_FILTER_LABELS,
  LINUX_FILTER_MODES,
  type LinuxFilterMode,
} from "@shared/linux-support";

interface LinuxFilterSelectProps {
  value: LinuxFilterMode;
  onChange: (mode: LinuxFilterMode) => void;
  id?: string;
  className?: string;
}

/** Dropdown that narrows a game list to titles IGDB lists for Linux. */
export default function LinuxFilterSelect({
  value,
  onChange,
  id,
  className,
}: Readonly<LinuxFilterSelectProps>) {
  return (
    <Select value={value} onValueChange={(v) => isLinuxFilterMode(v) && onChange(v)}>
      <SelectTrigger id={id} className={className} aria-label="Linux support filter">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {LINUX_FILTER_MODES.map((mode) => (
          <SelectItem key={mode} value={mode}>
            {LINUX_FILTER_LABELS[mode]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
