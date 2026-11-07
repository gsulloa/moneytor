"use client";

import { useSyncExternalStore } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

const subscribeNoop = () => () => {};

const OPTIONS = [
  { value: "light", label: "Claro", Icon: Sun },
  { value: "dark", label: "Oscuro", Icon: Moon },
  { value: "system", label: "Sistema", Icon: Monitor },
] as const;

export function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  // El tema solo se conoce en el cliente: evita marcar uno activo en el HTML del servidor.
  const mounted = useSyncExternalStore(subscribeNoop, () => true, () => false);

  return (
    <ToggleGroup
      aria-label="Tema"
      value={mounted && theme ? [theme] : []}
      onValueChange={(v) => {
        if (v[0]) setTheme(v[0]);
      }}
      variant="outline"
      size="sm"
      spacing={0}
    >
      {OPTIONS.map(({ value, label, Icon }) => (
        <ToggleGroupItem
          key={value}
          value={value}
          aria-label={label}
          title={label}
          className="size-11 cursor-pointer"
        >
          <Icon className="size-4" aria-hidden="true" />
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
