"use client";

import { createContext, useContext } from "react";
import type { HistoryRow } from "@/lib/sync-engine/categorize";
import type { AccountOption, CategoryOption } from "@/lib/transactions";

type TransactionOptions = {
  accounts: AccountOption[];
  categories: CategoryOption[];
  suggestionHistory: HistoryRow[];
};

const TransactionOptionsContext = createContext<TransactionOptions | null>(null);

export function TransactionOptionsProvider({
  accounts,
  categories,
  suggestionHistory = [],
  children,
}: Omit<TransactionOptions, "suggestionHistory"> & {
  suggestionHistory?: HistoryRow[];
  children: React.ReactNode;
}) {
  return (
    <TransactionOptionsContext.Provider value={{ accounts, categories, suggestionHistory }}>
      {children}
    </TransactionOptionsContext.Provider>
  );
}

export function useTransactionOptions(): TransactionOptions {
  const ctx = useContext(TransactionOptionsContext);
  if (!ctx) throw new Error("useTransactionOptions must be used within TransactionOptionsProvider");
  return ctx;
}
