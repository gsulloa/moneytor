import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { requireUser } from "@/server/auth";
import { getDuplicateGroups } from "@/server/duplicates";
import { DuplicateGroups } from "./duplicate-groups";

export async function DuplicatesSection() {
  const userId = await requireUser();
  const data = await getDuplicateGroups(userId);

  if (data.total === 0) {
    return (
      <Card>
        <CardContent className="flex flex-col items-start gap-2 text-sm text-muted-foreground">
          <p>No encontramos posibles duplicados.</p>
          <Link href="/movimientos" className={buttonVariants({ variant: "outline", size: "sm" })}>
            Ir a Movimientos
          </Link>
        </CardContent>
      </Card>
    );
  }

  return <DuplicateGroups groups={data.groups} total={data.total} />;
}
