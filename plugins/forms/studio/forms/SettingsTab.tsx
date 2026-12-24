import { useSearchParams } from "react-router";
import type { FormDataSource } from "../types";
import { PeopleSettings } from "./PeopleSettings";
import { ReviewSettings } from "./ReviewSettings";
import { StepsEditor } from "./StepsEditor";
import { SubmitSettings } from "./SubmitSettings";

/** Who can submit a form, how it is reviewed, and who works on it. */
export function SettingsTab({
  form,
  csrf,
}: {
  form: FormDataSource;
  csrf: string;
}) {
  const [searchParams] = useSearchParams();
  if (searchParams.get("steps") === "edit") {
    return <StepsEditor form={form} csrf={csrf} />;
  }
  return (
    <div className="mx-auto grid w-full max-w-3xl gap-8">
      <SubmitSettings form={form} csrf={csrf} />
      <ReviewSettings form={form} csrf={csrf} />
      <PeopleSettings form={form} csrf={csrf} />
    </div>
  );
}
