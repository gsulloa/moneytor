"use client";

import { createContext, useContext } from "react";
import type { AccountOption, CategoryOption } from "@/lib/transactions";

type TransactionOptions = { accounts: AccountOption[]; categories: CategoryOption[] };

const TransactionOptionsContext = createContext<TransactionOptions | null>(null);

export function TransactionOptionsProvider({
  accounts,
  categories,
  children,
}: TransactionOptions & { children: React.ReactNode }) {
  return (
    <TransactionOptionsContext.Provider value={{ accounts, categories }}>
      {children}
    </TransactionOptionsContext.Provider>
  );
}

export function useTransactionOptions(): TransactionOptions {
  const ctx = useContext(TransactionOptionsContext);
  if (!ctx) throw new Error("useTransactionOptions must be used within TransactionOptionsProvider");
  return ctx;
}
