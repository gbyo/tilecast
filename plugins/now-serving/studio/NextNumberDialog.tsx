import { useState } from "react";
import { ListRestart } from "lucide-react";
import {
  FormField,
  apiErrorMessage,
  toast,
  usePluginTranslation,
} from "@tilecast/studio";
import { Alert, AlertDescription } from "@tilecast/studio/ui/alert";
import { Button } from "@tilecast/studio/ui/button";
import { Checkbox } from "@tilecast/studio/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@tilecast/studio/ui/dialog";
import { Field, FieldLabel } from "@tilecast/studio/ui/field";
import { useQueueAction } from "./api";
import type { Queue } from "./types";
import en from "./locales/en.json";

/** Moves a queue to another number, for a new ticket roll or a fresh start. */
export function NextNumberDialog({ queue }: { queue: Queue }) {
  const { t } = usePluginTranslation("now_serving", en);
  const [open, setOpen] = useState(false);
  const [number, setNumber] = useState("");
  const [clear, setClear] = useState(false);
  const save = useQueueAction(queue.id);
  const value = Number(number);
  const valid =
    number.trim() !== "" &&
    Number.isInteger(value) &&
    value >= queue.firstNumber &&
    value <= queue.lastNumber;
  return (
    <>
      <Button
        variant="outline"
        onClick={() => {
          setNumber(String(queue.nextNumber));
          setClear(false);
          save.reset();
          setOpen(true);
        }}
      >
        <ListRestart data-icon="inline-start" aria-hidden="true" />
        {t("next.open")}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (!valid || save.isPending) return;
              save.mutate(
                { kind: "next", number: value, clear },
                {
                  onSuccess: (next) => {
                    setOpen(false);
                    toast.add({
                      title: t("next.saved", { number: next.next }),
                      type: "success",
                    });
                  },
                },
              );
            }}
          >
            <DialogHeader>
              <DialogTitle>{t("next.open")}</DialogTitle>
              <DialogDescription>
                {t("next.body", { name: queue.name })}
              </DialogDescription>
            </DialogHeader>
            <FormField
              id="next-number"
              type="number"
              inputMode="numeric"
              min={queue.firstNumber}
              max={queue.lastNumber}
              required
              label={t("next.number")}
              hint={t("next.range", {
                first: queue.firstNumber,
                last: queue.lastNumber,
              })}
              value={number}
              onChange={(event) => setNumber(event.target.value)}
            />
            <Field orientation="horizontal">
              <Checkbox
                id="next-clear"
                checked={clear}
                onCheckedChange={(checked) => setClear(checked)}
              />
              <FieldLabel htmlFor="next-clear">{t("next.clear")}</FieldLabel>
            </Field>
            {save.isError && (
              <Alert variant="destructive" role="alert">
                <AlertDescription>
                  {apiErrorMessage(save.error)}
                </AlertDescription>
              </Alert>
            )}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setOpen(false)}
              >
                {t("actions.cancel")}
              </Button>
              <Button type="submit" disabled={!valid || save.isPending}>
                {t("actions.save")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
