"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { REVIEW_DISMISS_NOTE_MAX } from "@/lib/sync-reviews";
import type { ResolveReviewInput, ReviewInboxItem } from "@/lib/sync-reviews";

const QUICK_NOTES = ["Ya está registrado", "No corresponde", "Lo arreglé a mano"];

export function ReviewDismissDialog({
  item,
  onOpenChange,
  onSubmit,
  pending,
}: {
  item: ReviewInboxItem | null;
  onOpenChange: (open: boolean) => void;
  onSubmit: (payload: ResolveReviewInput) => void;
  pending: boolean;
}) {
  return (
    <Dialog open={item !== null} onOpenChange={onOpenChange}>
      <DialogContent>
        {item ? (
          <DismissForm key={item.id} reviewId={item.id} onSubmit={onSubmit} pending={pending} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function DismissForm({
  reviewId,
  onSubmit,
  pending,
}: {
  reviewId: string;
  onSubmit: (payload: ResolveReviewInput) => void;
  pending: boolean;
}) {
  const uid = useId();
  const [note, setNote] = useState("");
  return (
    <>
      <DialogHeader>
        <DialogTitle>Descartar</DialogTitle>
        <DialogDescription>
          No se creará nada. bank-sync no volverá a mostrarlo en la bandeja.
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${uid}-note`}>Motivo</Label>
        <Input
          id={`${uid}-note`}
          required
          maxLength={REVIEW_DISMISS_NOTE_MAX}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <div className="flex flex-wrap gap-2">
          {QUICK_NOTES.map((n) => (
            <Button key={n} type="button" variant="outline" size="sm" onClick={() => setNote(n)}>
              {n}
            </Button>
          ))}
        </div>
      </div>
      <DialogFooter>
        <Button
          disabled={pending || note.trim() === ""}
          onClick={() => onSubmit({ action: "dismiss", reviewId, note })}
        >
          Descartar
        </Button>
      </DialogFooter>
    </>
  );
}
