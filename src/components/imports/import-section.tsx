import Link from "next/link";
import { ImportWizard } from "@/components/imports/import-wizard";
import { RecentImports } from "@/components/imports/recent-imports";
import { TemplateDownloads } from "@/components/imports/template-downloads";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { requireUser } from "@/server/auth";
import { listImportRefs, listRecentImports } from "@/server/imports";

export async function ImportSection() {
  const userId = await requireUser();
  const [refs, recent] = await Promise.all([listImportRefs(userId), listRecentImports(userId)]);
  const hasActiveAccount = refs.accounts.some((a) => !a.archived);

  return (
    <div className="flex flex-col gap-4">
      {hasActiveAccount ? (
        <>
          <TemplateDownloads />
          <ImportWizard accounts={refs.accounts} categories={refs.categories} />
        </>
      ) : (
        <Card>
          <CardContent className="flex flex-col items-start gap-2 text-sm text-muted-foreground">
            <p>Para importar movimientos primero crea una cuenta.</p>
            <Link href="/cuentas" className={buttonVariants({ variant: "outline", size: "sm" })}>
              Ir a Cuentas
            </Link>
          </CardContent>
        </Card>
      )}
      <RecentImports items={recent} />
    </div>
  );
}
