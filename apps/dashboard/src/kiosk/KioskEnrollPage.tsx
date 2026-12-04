import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Navigate, useNavigate } from "react-router";
import { Brand } from "../components/Brand";
import { Alert, AlertDescription } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../components/ui/card";
import { Field, FieldDescription, FieldLabel } from "../components/ui/field";
import { Input } from "../components/ui/input";
import { apiErrorMessage } from "../i18n";
import { kioskDeviceClient, kioskSessionKey } from "./api";

/** The shape of a code, not words: the same in every language. */
const codePattern = "ABCD-EFGH";

/**
 * Where a shared device becomes a kiosk: someone types the one-time code an
 * operator created in Studio. No account signs in here.
 */
export function KioskEnrollPage() {
  const { t } = useTranslation("plugins");
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [code, setCode] = useState("");
  const current = useQuery({
    queryKey: kioskSessionKey,
    queryFn: kioskDeviceClient.session,
    retry: false,
  });
  const enroll = useMutation({
    mutationFn: () => kioskDeviceClient.enroll(code),
    onSuccess: (view) => {
      queryClient.setQueryData(kioskSessionKey, view);
      void navigate("/kiosk", { replace: true });
    },
  });
  if (current.isSuccess && current.data) return <Navigate to="/kiosk" replace />;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (code.trim()) enroll.mutate();
  };
  return (
    <main className="flex min-h-svh items-center justify-center bg-muted p-6">
      <div className="flex w-full max-w-sm flex-col gap-6">
        <div className="flex justify-center">
          <Brand />
        </div>
        <Card>
          <CardHeader className="text-center">
            <CardTitle className="font-heading text-xl font-medium">
              <h1>{t("kiosks.enroll.title")}</h1>
            </CardTitle>
            <CardDescription>{t("kiosks.enroll.description")}</CardDescription>
          </CardHeader>
          <CardContent>
            <form className="grid gap-4" onSubmit={submit}>
              <Field>
                <FieldLabel htmlFor="kiosk-code">
                  {t("kiosks.enroll.code")}
                </FieldLabel>
                <Input
                  id="kiosk-code"
                  value={code}
                  autoComplete="one-time-code"
                  autoCapitalize="characters"
                  spellCheck={false}
                  maxLength={12}
                  placeholder={codePattern}
                  className="font-mono text-lg tracking-widest uppercase"
                  aria-invalid={enroll.isError || undefined}
                  onChange={(event) => setCode(event.target.value)}
                />
                <FieldDescription>{t("kiosks.enroll.hint")}</FieldDescription>
              </Field>
              {enroll.error && (
                <Alert variant="destructive" role="alert">
                  <AlertDescription>
                    {apiErrorMessage(enroll.error)}
                  </AlertDescription>
                </Alert>
              )}
              <Button type="submit" disabled={!code.trim() || enroll.isPending}>
                {t("kiosks.enroll.submit")}
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
