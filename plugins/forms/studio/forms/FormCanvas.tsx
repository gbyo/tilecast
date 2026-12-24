import { useEffect, useRef, useState } from "react";
import { MessageSquarePlus, Plus } from "lucide-react";
import { toast, usePluginTranslation } from "@tilecast/studio";
import { Button } from "@tilecast/studio/ui/button";
import { Card, CardContent } from "@tilecast/studio/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@tilecast/studio/ui/empty";
import { Input } from "@tilecast/studio/ui/input";
import { Textarea } from "@tilecast/studio/ui/textarea";
import en from "../locales/en.json";
import type { FormFieldControl } from "../types";
import { QuestionCard, type QuestionCommand } from "./QuestionCard";
import { QuestionTypePicker } from "./QuestionTypePicker";
import {
  dropQuestion,
  duplicateQuestion,
  MAX_QUESTIONS,
  moveItem,
  newQuestion,
  takenKeys,
  toField,
  withLabel,
  type DropEdge,
  type FormDraft,
  type Question,
} from "./questionModel";

/** The form as submitters see it, with each part edited in place. */
export function FormCanvas({
  draft,
  edit,
  problems,
  published,
  viewKeys,
  viewValues,
  activeId,
  onActivate,
}: {
  draft: FormDraft;
  edit: (change: (current: FormDraft) => FormDraft) => void;
  problems: Map<string, string>;
  /** Output type by key, for the questions of the published form. */
  published: Map<string, string>;
  /** Keys that saved views use. */
  viewKeys: Set<string>;
  /** Answers that saved views filter by, by question key. */
  viewValues: Map<string, Set<string>>;
  activeId: string | null;
  onActivate: (id: string | null) => void;
}) {
  const { t } = usePluginTranslation("forms", en);
  const root = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{
    id: string;
    over?: { id: string; edge: DropEdge };
  } | null>(null);
  // Focus follows a change once the list that change produced has rendered.
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    if (!focusNext.current) return;
    root.current?.querySelector<HTMLElement>(focusNext.current)?.focus();
    focusNext.current = null;
  });
  const undoToast = useRef<string | null>(null);
  useEffect(
    () => () => {
      if (undoToast.current) toast.close(undoToast.current);
    },
    [],
  );

  const { questions } = draft;
  const setQuestions = (change: (questions: Question[]) => Question[]) =>
    edit((current) => ({ ...current, questions: change(current.questions) }));
  const replace = (next: Question) =>
    setQuestions((current) =>
      current.map((question) => (question.uid === next.uid ? next : question)),
    );

  // Undo runs after later edits, so it needs the number of questions then.
  const count = useRef(questions.length);
  useEffect(() => {
    count.current = questions.length;
  });
  const insert = (question: Question, index: number) => {
    if (count.current >= MAX_QUESTIONS) {
      toast.add({ title: t("builder.limit", { max: MAX_QUESTIONS }) });
      return;
    }
    setQuestions((current) => [
      ...current.slice(0, index),
      question,
      ...current.slice(index),
    ]);
    onActivate(question.uid);
  };
  const add = (control: FormFieldControl) =>
    insert(
      newQuestion(control, takenKeys(questions, published.keys()), t),
      questions.length,
    );

  const close = (question: Question) => {
    focusNext.current = `[data-question="${question.uid}"] [data-slot="question-open"]`;
    onActivate(null);
  };

  const remove = (question: Question, index: number) => {
    const neighbor = questions[index + 1] ?? questions[index - 1];
    focusNext.current = neighbor
      ? `[data-question="${neighbor.uid}"] [data-slot="question-open"]`
      : "[data-add-question]";
    setQuestions((current) =>
      current.filter((other) => other.uid !== question.uid),
    );
    if (activeId === question.uid) onActivate(null);
    if (undoToast.current) toast.close(undoToast.current);
    const id = toast.add({
      title: t("builder.deleted", { name: toField(question, t).label }),
      actionProps: {
        children: t("builder.undo"),
        onClick: () => {
          insert(question, index);
          toast.close(id);
        },
      },
    });
    undoToast.current = id;
  };

  const run = (question: Question, index: number, command: QuestionCommand) => {
    const moveTo = (target: number) =>
      setQuestions((current) => moveItem(current, index, target));
    switch (command) {
      case "up":
        return moveTo(index - 1);
      case "down":
        return moveTo(index + 1);
      case "top":
        return moveTo(0);
      case "bottom":
        return moveTo(questions.length - 1);
      case "duplicate":
        return insert(
          duplicateQuestion(question, takenKeys(questions, published.keys())),
          index + 1,
        );
      case "delete":
        return remove(question, index);
    }
  };

  return (
    <div
      ref={root}
      className="rounded-xl bg-muted/50 p-3 sm:p-6 dark:bg-muted/20"
    >
      <div className="mx-auto grid max-w-xl gap-4">
        <Card size="sm">
          <CardContent className="grid gap-2">
            <Input
              aria-label={t("builder.formTitle")}
              placeholder={t("create.untitled")}
              className="h-auto border-transparent bg-transparent px-2 py-1 text-xl font-semibold hover:border-input md:text-xl dark:bg-transparent"
              value={draft.title}
              onChange={(event) =>
                edit((current) => ({ ...current, title: event.target.value }))
              }
            />
            <Textarea
              aria-label={t("builder.formDescription")}
              placeholder={t("builder.descriptionPlaceholder")}
              rows={1}
              className="min-h-0 resize-none border-transparent bg-transparent px-2 py-1 text-muted-foreground hover:border-input focus-visible:text-foreground dark:bg-transparent"
              value={draft.description}
              onChange={(event) =>
                edit((current) => ({
                  ...current,
                  description: event.target.value,
                }))
              }
            />
          </CardContent>
        </Card>

        {questions.length === 0 ? (
          <Empty className="border border-dashed py-8">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <MessageSquarePlus aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>{t("builder.empty")}</EmptyTitle>
              <EmptyDescription>{t("builder.emptyHint")}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ol
            aria-label={t("builder.questionList")}
            className="grid list-none gap-4"
            // The whole list takes the drop, so the gap between two questions
            // works as well as the questions beside it.
            onDragOver={(event) => {
              if (!drag) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
            }}
            onDrop={(event) => {
              if (!drag) return;
              event.preventDefault();
              const { id, over } = drag;
              if (over) {
                setQuestions((current) =>
                  dropQuestion(current, id, over.id, over.edge),
                );
              }
              setDrag(null);
            }}
          >
            {questions.map((question, index) => (
              <li key={question.uid} className="min-w-0">
                <QuestionCard
                  question={question}
                  position={{
                    first: index === 0,
                    last: index === questions.length - 1,
                  }}
                  active={question.uid === activeId}
                  problem={problems.get(question.uid)}
                  lockedType={published.get(question.key)}
                  keyLocked={
                    published.has(question.key) || viewKeys.has(question.key)
                  }
                  viewValues={viewValues.get(question.key)}
                  dragging={drag?.id === question.uid}
                  dropEdge={
                    drag?.over?.id === question.uid ? drag.over.edge : null
                  }
                  onOpen={() => onActivate(question.uid)}
                  onClose={() => close(question)}
                  onChange={replace}
                  onRename={(label) =>
                    replace(
                      withLabel(
                        question,
                        label,
                        takenKeys(questions, published.keys(), question.uid),
                        published.has(question.key) ||
                          viewKeys.has(question.key),
                      ),
                    )
                  }
                  onCommand={(command) => run(question, index, command)}
                  onDragStart={() => setDrag({ id: question.uid })}
                  onDragEnd={() => setDrag(null)}
                  onDragOver={(edge) =>
                    setDrag((current) =>
                      !current ||
                      (current.over?.id === question.uid &&
                        current.over.edge === edge)
                        ? current
                        : { ...current, over: { id: question.uid, edge } },
                    )
                  }
                />
              </li>
            ))}
          </ol>
        )}

        {questions.length < MAX_QUESTIONS ? (
          <QuestionTypePicker
            returnFocus={false}
            onPick={add}
            trigger={
              <Button
                type="button"
                variant="outline"
                data-add-question
                className="h-11 border-dashed bg-transparent"
              />
            }
          >
            <Plus data-icon="inline-start" aria-hidden="true" />
            {t("builder.addQuestion")}
          </QuestionTypePicker>
        ) : (
          <p className="text-center text-sm text-muted-foreground">
            {t("builder.limit", { max: MAX_QUESTIONS })}
          </p>
        )}
      </div>
    </div>
  );
}
