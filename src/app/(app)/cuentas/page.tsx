import { Suspense } from "react";
import { AccountsList } from "@/components/accounts/accounts-list";
import { AccountsListSkeleton } from "@/components/accounts/accounts-list-skeleton";
import { CreateAccountDialog } from "@/components/accounts/create-account-dialog";

export const metadata = { title: "Cuentas" };

export default function CuentasPage() {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Cuentas</h1>
        <CreateAccountDialog />
      </div>
      <Suspense fallback={<AccountsListSkeleton />}>
        <AccountsList />
      </Suspense>
    </div>
  );
}
