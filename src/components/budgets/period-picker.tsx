import Form from "next/form";
import Link from "next/link";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function PeriodPicker({
  action,
  label,
  inputId,
  referenceDate,
  isToday,
}: {
  action: "/presupuestos" | "/dashboard";
  label: string;
  inputId: string;
  referenceDate: string;
  isToday: boolean;
}) {
  return (
    <Form action={action} className="flex items-end gap-2">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={inputId}>{label}</Label>
        <Input
          id={inputId}
          type="date"
          name="fecha"
          defaultValue={referenceDate}
          required
          className="w-auto"
        />
      </div>
      <Button type="submit" variant="outline">
        Ver
      </Button>
      {!isToday ? (
        <Link href={action} className={buttonVariants({ variant: "ghost" })}>
          Volver a hoy
        </Link>
      ) : null}
    </Form>
  );
}
