"use client";

import { createContext, useContext, useMemo, useState, type Dispatch, type SetStateAction } from "react";

type HighlightCtx = {
  active: string | null;
  setActive: Dispatch<SetStateAction<string | null>>;
};

const Ctx = createContext<HighlightCtx | null>(null);

/** Estado compartido entre la dona y la lista: clave del segmento resaltado. */
export function CategoryHighlightProvider({ children }: { children: React.ReactNode }) {
  const [active, setActive] = useState<string | null>(null);
  const value = useMemo(() => ({ active, setActive }), [active]);
  return <Ctx value={value}>{children}</Ctx>;
}

export function useCategoryHighlight(): HighlightCtx {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useCategoryHighlight requiere CategoryHighlightProvider");
  return ctx;
}
