import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { ACCOUNT_TYPE_LABELS, type AccountListItem } from "@/lib/accounts";
import { formatMoney } from "@/lib/money";
import { todayInTimeZone } from "@/lib/periods";
import { cn } from "@/lib/utils";
import { listAccountsWithBalance } from "@/server/accounts";
import { requireUser } from "@/server/auth";
import { AccountRowActions } from "./account-row-actions";
import { ReconciliationLine } from "./reconciliation-line";
import { RentabilityLine } from "./rentability-line";

function AccountCards({
  items,
  year,
  dim,
}: {
  items: AccountListItem[];
  year: string;
  dim?: boolean;
}) {
  return (
    <ul className="flex flex-col gap-3">
      {items.map((a) => (
        <li key={a.id}>
          <Card className={cn(dim && "opacity-70")}>
            <CardContent className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-col gap-1.5">
                <span className="font-medium">{a.name}</span>
                <div className="flex gap-1.5">
                  <Badge variant="secondary">{ACCOUNT_TYPE_LABELS[a.type]}</Badge>
                  <Badge variant="outline">{a.currency}</Badge>
                </div>
                {a.reconciliation && !a.archived && (
                  <ReconciliationLine reconciliation={a.reconciliation} currency={a.currency} />
                )}
                {a.valuation && (
                  <RentabilityLine valuation={a.valuation} currency={a.currency} year={year} />
                )}
              </div>
              <div className="flex flex-col gap-1 sm:items-end">
                <span
                  className={cn(
                    "text-lg font-semibold tabular-nums",
                    a.balanceMinor < 0 && "text-destructive",
                  )}
                >
                  {formatMoney(a.balanceMinor, a.currency)}
                </span>
                <AccountRowActions account={a} />
              </div>
            </CardContent>
          </Card>
        </li>
      ))}
    </ul>
  );
}

export async function AccountsList() {
  const userId = await requireUser();
  const items = await listAccountsWithBalance(userId);
  const year = todayInTimeZone().slice(0, 4);
  const active = items.filter((a) => !a.archived);
  const archived = items.filter((a) => a.archived);

  if (items.length === 0) {
    return (
      <Card>
        <CardContent className="text-sm text-muted-foreground">
          Aún no tienes cuentas. Crea la primera con «Nueva cuenta».
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {active.length > 0 ? (
        <AccountCards items={active} year={year} />
      ) : (
        <p className="text-sm text-muted-foreground">No tienes cuentas activas.</p>
      )}
      {archived.length > 0 && (
        <details className="group">
          <summary className="cursor-pointer text-sm text-muted-foreground">
            Archivadas ({archived.length})
          </summary>
          <div className="mt-3">
            <AccountCards items={archived} year={year} dim />
          </div>
        </details>
      )}
    </div>
  );
}
