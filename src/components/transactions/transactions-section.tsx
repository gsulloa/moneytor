import { ArrowLeftRight, Plus } from "lucide-react";
import Link from "next/link";
import { ExportDialog } from "@/components/transactions/export-dialog";
import { TransactionFilters } from "@/components/transactions/transaction-filters";
import { TransactionFormDialog } from "@/components/transactions/transaction-form-dialog";
import { TransactionOptionsProvider } from "@/components/transactions/transaction-options";
import { TransferFormDialog } from "@/components/transactions/transfer-form-dialog";
import { TransactionsList } from "@/components/transactions/transactions-list";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import type { CategoryKindValue } from "@/lib/categories";
import { todayInTimeZone } from "@/lib/periods";
import {
  parseTransactionSearchParams,
  type AccountOption,
  type CategoryOption,
} from "@/lib/transactions";
import { listAccountsWithBalance } from "@/server/accounts";
import { requireUser } from "@/server/auth";
import { listCategories } from "@/server/categories";
import { listSuggestionHistory } from "@/server/category-suggestions";
import { listTransactions } from "@/server/transactions";

export async function TransactionsSection({
  searchParams,
}: Pick<PageProps<"/movimientos">, "searchParams">) {
  const userId = await requireUser();
  const { filters, cursor } = parseTransactionSearchParams(await searchParams);
  const [accountRows, categoryRows, page, suggestionHistory] = await Promise.all([
    listAccountsWithBalance(userId),
    listCategories(userId),
    listTransactions(userId, filters, cursor),
    listSuggestionHistory(userId),
  ]);
  const accounts: AccountOption[] = accountRows.map((a) => ({
    id: a.id,
    name: a.name,
    currency: a.currency,
    archived: a.archived,
  }));
  const categories: CategoryOption[] = categoryRows.map((c) => ({
    id: c.id,
    name: c.name,
    kind: c.kind as CategoryKindValue,
    color: c.color,
    icon: c.icon,
    archived: c.archivedAt !== null,
  }));
  const activeAccounts = accounts.filter((a) => !a.archived).length;
  const hasActiveAccount = activeAccounts > 0;
  const today = todayInTimeZone();

  return (
    <TransactionOptionsProvider
      accounts={accounts}
      categories={categories}
      suggestionHistory={suggestionHistory}
    >
      <div className="flex flex-col gap-4">
        {hasActiveAccount ? (
          <div className="flex flex-wrap gap-2">
            <TransactionFormDialog
              trigger={
                <Button>
                  <Plus aria-hidden="true" /> Nuevo movimiento
                </Button>
              }
            />
            {activeAccounts >= 2 ? (
              <TransferFormDialog
                trigger={
                  <Button variant="outline">
                    <ArrowLeftRight aria-hidden="true" /> Nueva transferencia
                  </Button>
                }
              />
            ) : null}
            <ExportDialog today={today} />
          </div>
        ) : (
          <>
            {accounts.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                <ExportDialog today={today} />
              </div>
            ) : null}
            <Card>
              <CardContent className="flex flex-col items-start gap-2 text-sm text-muted-foreground">
                <p>Para registrar movimientos primero crea una cuenta.</p>
                <Link href="/cuentas" className={buttonVariants({ variant: "outline", size: "sm" })}>
                  Ir a Cuentas
                </Link>
              </CardContent>
            </Card>
          </>
        )}
        {accounts.length > 0 ? (
          <TransactionFilters filters={filters} accounts={accounts} categories={categories} />
        ) : null}
        <TransactionsList
          items={page.items}
          filters={filters}
          cursor={cursor}
          nextCursor={page.nextCursor}
        />
      </div>
    </TransactionOptionsProvider>
  );
}
